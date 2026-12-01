import assert from 'node:assert/strict';
import app from '../src/index.ts';
import { findHandler } from '../src/handlers/index.ts';
import { twitterHandler } from '../src/handlers/twitter.ts';
import {
    LIVE_BROADCAST_CACHE_TTL_SECONDS,
    parseTwitterBroadcastHtml,
    twitterBroadcastHandler,
} from '../src/handlers/twitter_broadcast.ts';
import type { EmbedData, Env } from '../src/types.ts';
import { encodeActivitySource, generateEmbedHTML } from '../src/utils/embed.ts';
import { clearEmbedMemoryCache, effectiveCacheTtlSeconds } from '../src/utils/embed_cache.ts';
import { parseTwitterBroadcastUrl, parseTwitterUrl } from '../src/utils/fetch.ts';

const env: Env = {
    SITE_NAME: 'FixEmbed',
    BRANDING_NAME: 'FixEmbed',
    EMBED_DOMAIN: 'fixembed.app',
    ENABLE_CACHE: 'false',
    CACHE_TTL: '300',
};

const LIVE_ID = '2ybpzvlpKYJlnP';
const ENDED_ID = '1BRJjPqnBqaKw';
const LIVE_THUMBNAIL = 'https://prod-fastly-p.video.pscp.tv/Transcoding/v1/live_thumbnail/pdxa/eyJkIjowfQ/'
    + `${LIVE_ID}/latest.jpg?token=abc.def.ghi&service=proxsee&digest=xyz&ts=898075995`;
const ENDED_THUMBNAIL = 'https://prod-fastly-a.video.pscp.tv/Transcoding/v1/replay_thumbnail/us-east-1/'
    + 'periscope-replay-direct-prod-us-east-1-public/eyJkIjowfQ/abc/chunk_1_883_a.jpg?token=t&digest=d';
const HLS = `https://prod-fastly-p.video.pscp.tv/Transcoding/v1/hls/${LIVE_ID}/non_transcode/pdxa/master_dynamic_delta.m3u8?type=live`;

function escapeAttribute(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

/** The tag layout X serves Discordbot for a broadcast page (content before name/property). */
function broadcastPage(tags: Record<string, string>): string {
    const meta = Object.entries(tags).map(([key, value]) => {
        const attribute = key.startsWith('og:') || key.startsWith('video:') ? 'property' : 'name';
        return `<meta content="${escapeAttribute(value)}" ${attribute}="${key}"/>`;
    });
    return `<!DOCTYPE html><html><head><meta charSet="utf-8"/>${meta.join('')}<title>x</title></head><body></body></html>`;
}

const LIVE_PAGE = broadcastPage({
    'og:type': 'video.other',
    'og:url': `https://x.com/i/broadcasts/${LIVE_ID}`,
    'og:title': 'SpaceX Super Intelligence',
    'og:description': 'Groktimus Diablo IV Livestream',
    'og:image': LIVE_THUMBNAIL,
    'og:video:url': HLS,
    'og:video:type': 'application/x-mpegURL',
    'video:release_date': '2026-12-01T18:31:38.900Z',
    'twitter:creator': '@SpaceXSI',
    'twitter:label2': 'Views',
    'twitter:data2': '54,239',
    'twitter:text:broadcast_title': 'Groktimus Diablo IV Livestream',
    'twitter:text:broadcast_id': LIVE_ID,
    'twitter:text:broadcaster_display_name': 'SpaceX Super Intelligence',
    'twitter:text:broadcaster_username': 'SpaceXSI',
    'twitter:image:broadcast_thumbnail': LIVE_THUMBNAIL,
    'twitter:string:broadcast_start_time': '1796149898900',
    'twitter:string:broadcast_state': 'RUNNING',
});

const ENDED_PAGE = broadcastPage({
    'og:title': 'Developers',
    'og:description': 'Migrating developer apps to the X API 2',
    'og:image': ENDED_THUMBNAIL,
    'video:release_date': '2024-05-14T17:59:28.025Z',
    'twitter:creator': '@XDevelopers',
    'twitter:label2': 'Views',
    'twitter:data2': '46,978',
    'twitter:text:broadcast_title': 'Migrating developer apps to the X API 2',
    'twitter:text:broadcast_id': ENDED_ID,
    'twitter:text:broadcaster_display_name': 'Developers',
    'twitter:text:broadcaster_username': 'XDevelopers',
    'twitter:image:broadcast_thumbnail': ENDED_THUMBNAIL,
    'twitter:string:broadcast_start_time': '1715709568025',
    'twitter:string:broadcast_end_time': '1715711338908',
    'twitter:string:broadcast_state': 'ENDED',
});

const NOT_FOUND_PAGE = '<html><head><meta property="og:title" content="Broadcast Not Found - X Live | 404 Error"/></head></html>';

type MockOptions = { profile?: 'ok' | 'fail'; profilePage?: 'ok' | 'fail' };

function profilePage(handle: string): string {
    return broadcastPage({
        'og:title': `${handle} (@${handle}) on X`,
        'og:image': `https://pbs.twimg.com/profile_images/9/${handle}_400x400.jpg`,
    });
}

function mockX(options: MockOptions = {}): { restore: () => void; requests: string[] } {
    const originalFetch = globalThis.fetch;
    const requests: string[] = [];
    globalThis.fetch = async (input, init) => {
        const url = String(input);
        requests.push(url);
        if (url === `https://x.com/i/broadcasts/${LIVE_ID}`) {
            assert.match(String(new Headers(init?.headers).get('User-Agent')), /Discordbot/);
            return new Response(LIVE_PAGE, { headers: { 'Content-Type': 'text/html' } });
        }
        if (url === `https://x.com/i/broadcasts/${ENDED_ID}`) {
            return new Response(ENDED_PAGE, { headers: { 'Content-Type': 'text/html' } });
        }
        if (url.startsWith('https://x.com/i/broadcasts/')) {
            return new Response(NOT_FOUND_PAGE, { status: 404 });
        }
        if (/^https:\/\/x\.com\/\w+$/.test(url)) {
            if (options.profilePage === 'fail') return new Response('busy', { status: 503 });
            return new Response(profilePage(url.slice('https://x.com/'.length)));
        }
        if (url.startsWith('https://api.fxtwitter.com/')) {
            if (options.profile === 'fail') return new Response('nope', { status: 500 });
            const handle = decodeURIComponent(url.slice('https://api.fxtwitter.com/'.length));
            return Response.json({
                code: 200,
                user: {
                    screen_name: handle,
                    name: handle,
                    avatar_url: `https://pbs.twimg.com/profile_images/1/${handle}_normal.jpg`,
                    verification: { verified: true, type: 'business' },
                },
            });
        }
        throw new Error('Unexpected request: ' + url);
    };
    return { restore: () => { globalThis.fetch = originalFetch; }, requests };
}

export const twitterBroadcastTests = [
    {
        name: 'X broadcast URLs parse on every X host and leave status links to the post handler',
        run() {
            const accepted = [
                `https://x.com/i/broadcasts/${LIVE_ID}`,
                `https://www.x.com/i/broadcasts/${LIVE_ID}/`,
                `https://twitter.com/i/broadcasts/${LIVE_ID}?s=20`,
                `https://mobile.twitter.com/i/broadcasts/${LIVE_ID}`,
                `https://mobile.x.com/i/broadcasts/${LIVE_ID}#chat`,
                `https://fxtwitter.com/i/broadcasts/${LIVE_ID}`,
                `https://vxtwitter.com/i/broadcasts/${LIVE_ID}`,
                `https://fixupx.com/i/broadcasts/${LIVE_ID}`,
                `x.com/i/broadcasts/${LIVE_ID}`,
            ];
            for (const url of accepted) {
                assert.deepEqual(parseTwitterBroadcastUrl(url), { broadcastId: LIVE_ID }, url);
                assert.equal(findHandler(url), twitterBroadcastHandler, url);
            }
            const rejected = [
                `https://notx.com/i/broadcasts/${LIVE_ID}`,
                `https://example.com/?u=https://x.com/i/broadcasts/${LIVE_ID}`,
                `https://x.com/i/broadcasts/`,
                `https://x.com/i/broadcasts/${LIVE_ID}..evil`,
                `https://x.com/i/spaces/${LIVE_ID}`,
                'https://x.com/jack/status/20',
            ];
            for (const url of rejected) {
                assert.equal(parseTwitterBroadcastUrl(url), null, url);
            }
            assert.equal(findHandler('https://x.com/jack/status/20'), twitterHandler);
            assert.equal(parseTwitterUrl(`https://x.com/i/broadcasts/${LIVE_ID}`), null);
        },
    },
    {
        name: 'X broadcast page metadata parses live and ended broadcasts and rejects other pages',
        run() {
            const live = parseTwitterBroadcastHtml(LIVE_PAGE, LIVE_ID);
            assert.deepEqual(live, {
                id: LIVE_ID,
                title: 'Groktimus Diablo IV Livestream',
                displayName: 'SpaceX Super Intelligence',
                username: 'SpaceXSI',
                state: 'RUNNING',
                views: 54239,
                startedAt: '2026-12-01T18:31:38.900Z',
                endedAt: undefined,
                thumbnail: LIVE_THUMBNAIL,
            });
            const ended = parseTwitterBroadcastHtml(ENDED_PAGE, ENDED_ID);
            assert.equal(ended?.state, 'ENDED');
            assert.equal(ended?.endedAt, '2024-05-14T18:28:58.908Z');
            assert.equal(ended?.thumbnail, ENDED_THUMBNAIL);
            assert.equal(parseTwitterBroadcastHtml(LIVE_PAGE, ENDED_ID), undefined);
            assert.equal(parseTwitterBroadcastHtml(NOT_FOUND_PAGE, LIVE_ID), undefined);
            const foreignImage = LIVE_PAGE.replaceAll(escapeAttribute(LIVE_THUMBNAIL), 'https://evil.example/x.jpg');
            assert.equal(parseTwitterBroadcastHtml(foreignImage, LIVE_ID)?.thumbnail, undefined);
        },
    },
    {
        name: 'live X broadcast renders a branded X card with a short cache cap and no HLS video',
        async run() {
            const mock = mockX();
            try {
                const result = await twitterBroadcastHandler.handle(`https://twitter.com/i/broadcasts/${LIVE_ID}?s=20`, env);
                assert.equal(result.success, true);
                assert.equal(result.source, 'first-party');
                assert.equal(result.cacheTtlSeconds, LIVE_BROADCAST_CACHE_TTL_SECONDS);
                const data = result.data as EmbedData;
                assert.equal(data.platform, 'twitter');
                assert.equal(data.url, `https://x.com/i/broadcasts/${LIVE_ID}`);
                assert.equal(data.title, '@SpaceXSI');
                assert.equal(data.authorName, 'SpaceX Super Intelligence');
                assert.equal(data.authorHandle, '@SpaceXSI');
                assert.equal(data.authorUrl, 'https://x.com/SpaceXSI');
                assert.equal(data.authorAvatar, 'https://pbs.twimg.com/profile_images/9/SpaceXSI.jpg');
                assert.equal(data.authorVerification, 'organization');
                assert.equal(data.description, 'Groktimus Diablo IV Livestream\n\n🔴 LIVE now on X');
                assert.equal(data.siteName, 'FixEmbed • 𝕏 Twitter • 🔴 LIVE');
                assert.equal(data.image, LIVE_THUMBNAIL);
                assert.equal(data.video, undefined);
                assert.equal(data.stats, '👁 54.2K');
                assert.equal(data.timestamp, '2026-12-01T18:31:38.900Z');
                assert.deepEqual(data.mediaDescriptions, ['Groktimus Diablo IV Livestream']);
                assert.deepEqual(mock.requests.sort(), [
                    'https://api.fxtwitter.com/SpaceXSI',
                    'https://x.com/SpaceXSI',
                    `https://x.com/i/broadcasts/${LIVE_ID}`,
                ]);
            } finally {
                mock.restore();
            }
        },
    },
    {
        name: 'ended X broadcast says it ended, shows its length, and keeps the normal cache TTL',
        async run() {
            const mock = mockX();
            try {
                const result = await twitterBroadcastHandler.handle(`https://x.com/i/broadcasts/${ENDED_ID}`, env);
                assert.equal(result.success, true);
                assert.equal(result.cacheTtlSeconds, undefined);
                assert.equal(
                    result.data?.description,
                    'Migrating developer apps to the X API 2\n\n⏹️ Live broadcast ended · 29:31',
                );
                assert.equal(result.data?.siteName, 'FixEmbed • 𝕏 Twitter • Broadcast ended');
                assert.equal(result.data?.image, ENDED_THUMBNAIL);
                assert.equal(result.data?.stats, '👁 47K');
            } finally {
                mock.restore();
            }
        },
    },
    {
        name: 'X broadcast avatar survives a flaky FxTwitter lookup and the card survives both failing',
        async run() {
            let mock = mockX({ profile: 'fail' });
            try {
                const result = await twitterBroadcastHandler.handle(`https://x.com/i/broadcasts/${LIVE_ID}`, env);
                assert.equal(result.success, true);
                assert.equal(result.data?.authorAvatar, 'https://pbs.twimg.com/profile_images/9/SpaceXSI.jpg');
                assert.equal(result.data?.authorVerification, undefined);
            } finally {
                mock.restore();
            }
            mock = mockX({ profile: 'ok', profilePage: 'fail' });
            try {
                const result = await twitterBroadcastHandler.handle(`https://x.com/i/broadcasts/${LIVE_ID}`, env);
                assert.equal(result.data?.authorAvatar, 'https://pbs.twimg.com/profile_images/1/SpaceXSI.jpg');
            } finally {
                mock.restore();
            }
            mock = mockX({ profile: 'fail', profilePage: 'fail' });
            try {
                const result = await twitterBroadcastHandler.handle(`https://x.com/i/broadcasts/${LIVE_ID}`, env);
                assert.equal(result.success, true);
                assert.equal(result.data?.authorAvatar, undefined);
                assert.equal(result.data?.authorName, 'SpaceX Super Intelligence');
                assert.equal(result.data?.image, LIVE_THUMBNAIL);
            } finally {
                mock.restore();
            }
        },
    },
    {
        name: 'missing X broadcast falls back to the original link on both embed routes',
        async run() {
            const mock = mockX();
            const missing = 'https://x.com/i/broadcasts/1zzzzzzzzzzzz';
            try {
                const result = await twitterBroadcastHandler.handle(missing, env);
                assert.equal(result.success, false);
                assert.equal(result.redirect, missing);

                const html = await app.request(`/embed?url=${encodeURIComponent(missing)}`, {
                    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Discordbot/2.0)' },
                }, env);
                assert.equal(html.status, 302);
                assert.equal(html.headers.get('Location'), missing);

                const json = await app.request(`/api/embed?url=${encodeURIComponent(missing)}`, {}, env);
                assert.equal(json.status, 500);
                assert.equal((await json.json() as { redirect?: string }).redirect, missing);
            } finally {
                mock.restore();
            }
        },
    },
    {
        name: 'X broadcast flows through /api/embed, Discord HTML, and the activity status hop',
        async run() {
            const mock = mockX();
            clearEmbedMemoryCache();
            const source = `https://x.com/i/broadcasts/${LIVE_ID}`;
            try {
                const api = await app.request(`/api/embed?url=${encodeURIComponent(source)}`, {}, env);
                assert.equal(api.status, 200);
                const body = await api.json() as { platform?: string; data?: EmbedData };
                assert.equal(body.platform, 'twitter');
                assert.equal(body.data?.image, LIVE_THUMBNAIL);

                const html = generateEmbedHTML(body.data as EmbedData, 'Mozilla/5.0 (compatible; Discordbot/2.0)');
                assert.match(html, /<meta property="og:title" content="SpaceX Super Intelligence \(@SpaceXSI\)">/);
                assert.ok(html.includes(`<meta property="og:image" content="${escapeAttribute(LIVE_THUMBNAIL)}">`));
                assert.match(html, /<meta name="twitter:card" content="summary_large_image">/);
                assert.doesNotMatch(html, /og:video|m3u8/);

                const status = await app.request(
                    `/users/SpaceXSI/statuses/${encodeActivitySource(source)}`,
                    {},
                    env,
                );
                assert.equal(status.status, 200);
                const activity = await status.json() as {
                    url?: string;
                    content?: string;
                    media_attachments?: Array<{ type: string; url: string }>;
                    account?: { display_name?: string; avatar?: string };
                };
                assert.equal(activity.url, source);
                assert.match(activity.content || '', /Groktimus Diablo IV Livestream/);
                assert.match(activity.content || '', /LIVE now on X/);
                assert.deepEqual(activity.media_attachments?.map((item) => [item.type, item.url]), [
                    ['image', LIVE_THUMBNAIL],
                ]);
                assert.equal(activity.account?.display_name, 'SpaceX Super Intelligence');
            } finally {
                mock.restore();
                clearEmbedMemoryCache();
            }
        },
    },
    {
        name: 'live X broadcast is cached for at most a minute while other cards keep CACHE_TTL',
        async run() {
            assert.equal(effectiveCacheTtlSeconds(300, { success: true, cacheTtlSeconds: 60 }), 60);
            assert.equal(effectiveCacheTtlSeconds(30, { success: true, cacheTtlSeconds: 60 }), 30);
            assert.equal(effectiveCacheTtlSeconds(300, { success: true }), 300);

            const mock = mockX();
            const originalCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
            const entries = new Map<string, Response>();
            const pendingWrites: Promise<unknown>[] = [];
            const cacheKey = (key: Request | string) => typeof key === 'string' ? key : key.url;
            const executionContext = {
                waitUntil(promise: Promise<unknown>) { pendingWrites.push(promise); },
                passThroughOnException() {},
            } as ExecutionContext;
            Object.defineProperty(globalThis, 'caches', {
                configurable: true,
                value: {
                    async open() {
                        return {
                            async match(key: Request | string) { return entries.get(cacheKey(key))?.clone(); },
                            async put(key: Request | string, response: Response) {
                                entries.set(cacheKey(key), response.clone());
                            },
                        };
                    },
                },
            });
            clearEmbedMemoryCache();
            try {
                const cacheEnv = { ...env, ENABLE_CACHE: 'true', CACHE_TTL: '300' };
                for (const id of [LIVE_ID, ENDED_ID]) {
                    const source = encodeURIComponent(`https://x.com/i/broadcasts/${id}`);
                    const response = await app.request(`/api/embed?url=${source}`, {}, cacheEnv, executionContext);
                    assert.equal(response.status, 200);
                    assert.equal(response.headers.get('X-FixEmbed-Cache'), 'MISS');
                }
                await Promise.all(pendingWrites.splice(0));
                const stored = [...entries.values()].map((entry) => entry.headers.get('Cache-Control'));
                assert.deepEqual(stored.sort(), [
                    'public, max-age=0, s-maxage=300',
                    'public, max-age=0, s-maxage=60',
                ]);
            } finally {
                mock.restore();
                clearEmbedMemoryCache();
                if (originalCaches) Object.defineProperty(globalThis, 'caches', originalCaches);
                else delete (globalThis as { caches?: unknown }).caches;
            }
        },
    },
];
