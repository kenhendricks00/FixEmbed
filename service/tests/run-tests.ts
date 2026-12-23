import assert from 'node:assert/strict';
import { routeTests } from './routes.ts';
import { redditVideoTests } from './reddit_video.ts';
import { twitterBroadcastTests } from './twitter_broadcast.ts';

import app, { STATUS_PROBES } from '../src/index.ts';
import { findHandler } from '../src/handlers/index.ts';
import { selectTwitterVideoVariant, twitterHandler } from '../src/handlers/twitter.ts';
import {
    normalizeGraphQLTweet,
    normalizeTwitterWebsiteCard,
} from '../src/handlers/twitter_graphql.ts';
import { instagramHandler, recoverInstagramPoster } from '../src/handlers/instagram.ts';
import { redditHandler } from '../src/handlers/reddit.ts';
import { parseYouTubeCommunityPostHtml, youtubeHandler } from '../src/handlers/youtube.ts';
import { pixivHandler } from '../src/handlers/pixiv.ts';
import { bilibiliHandler } from '../src/handlers/bilibili.ts';
import { pinterestHandler } from '../src/handlers/pinterest.ts';
import { blueskyHandler, buildBlueskyContent } from '../src/handlers/bluesky.ts';
import { threadsHandler } from '../src/handlers/threads.ts';
import { tiktokHandler } from '../src/handlers/tiktok.ts';
import { tumblrHandler } from '../src/handlers/tumblr.ts';
import { twitchHandler } from '../src/handlers/twitch.ts';
import { deviantartHandler } from '../src/handlers/deviantart.ts';
import type { EmbedData, Env, HandlerResponse } from '../src/types.ts';
import { assessProbeResult } from '../src/utils/status.ts';
import {
    StatusProbeTimeoutError,
    StatusReportCache,
    withStatusProbeDeadline,
} from '../src/utils/status_report_cache.ts';
import { deriveMetaShortcodeTimestamp, extractPostTimestampFromHtml } from '../src/utils/timestamp.ts';
import {
    docsHtml,
    indexHtml,
    platformLandingHtml,
    privacyHtml,
    statusHtml,
    stylesCss,
    supportHtml,
    tosHtml,
} from '../src/utils/static_site.ts';
import {
    discordInstallUrl,
    parseInstallContext,
    parseInstallSource,
} from '../src/utils/install.ts';
import { handleTopGgWebhook } from '../src/webhooks/topgg.ts';
import { redactInstagramVideoRelayRequestLog } from '../src/routes/instagram_video_relay.ts';
import { encodeActivitySource, formatActivityContent, generateEmbedHTML, normalizeEmbedLayout } from '../src/utils/embed.ts';
import { EMBED_RETRY_WINDOW_MS, prepareEmbedRequest } from '../src/utils/embed_request.ts';
import { clearEmbedMemoryCache } from '../src/utils/embed_cache.ts';
import { applyRequestedTranslation, languageName, normalizeLanguage } from '../src/utils/translation.ts';
import { clearAtprotoCaches, parseAtprotoPostUrl } from '../src/utils/atproto.ts';
import {
    cleanUrl,
    createTimeoutBudget,
    parseBlueskyUrl,
    parseInstagramUrl,
    parseRedditUrl,
    parseTwitterUrl,
    truncateText,
} from '../src/utils/fetch.ts';

/** A complete first-party Instagram carousel card, as /api/embed returns it. */
function instagramCardFixture(): EmbedData {
    return {
        title: 'A two-image carousel',
        description: '',
        caption: 'A two-image carousel',
        url: 'https://www.instagram.com/p/TwoHopCard/',
        siteName: 'FixEmbed \u2022 \u{1F4F7} Instagram',
        authorName: 'creator',
        authorHandle: 'creator',
        authorUrl: 'https://www.instagram.com/creator/',
        images: [
            'https://scontent.example.cdninstagram.com/one.jpg',
            'https://scontent.example.cdninstagram.com/two.jpg',
        ],
        image: 'https://scontent.example.cdninstagram.com/one.jpg',
        color: '#E4405F',
        platform: 'instagram',
    };
}

type TestCase = {
    name: string;
    run: () => void | Promise<void>;
};

// Shape of https://bsky.app/profile/perrydotto.net/post/3n24qxsnkfs2k: a quote
// post (recordWithMedia) whose own media is a video, quoting an image post.
const PERRY_DID = 'did:plc:24b5qiscvu647kyfrx2lqahv';
const PERRY_VIDEO_CID = 'bafkreic5x5jbahvxvvg23gpvez3saszdzwrctez4wztevfpero4ikcgpfm';
const IGN_DID = 'did:plc:xwqgusybtrpm67tcwqdfmzvy';
const IGN_IMAGE = 'https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:xwqgusybtrpm67tcwqdfmzvy/bafkreih2g7bhzn4sjulp4kcwa77vqekqkxcv4wiuip5lqsx5cuzlmioxmi';

function blueskyVideoView(did: string, cid: string, width: number, height: number) {
    const base = `https://video.bsky.app/watch/${encodeURIComponent(did)}/${cid}`;
    return {
        $type: 'app.bsky.embed.video#view',
        cid,
        playlist: `${base}/playlist.m3u8`,
        thumbnail: `${base}/thumbnail.jpg`,
        alt: 'A video.',
        aspectRatio: { width, height },
        presentation: 'default',
    };
}

function ignQuotedRecord(embeds: unknown[] = [{
    $type: 'app.bsky.embed.images#view',
    images: [{
        thumb: IGN_IMAGE.replace('feed_fullsize', 'feed_thumbnail'),
        fullsize: IGN_IMAGE,
        alt: '',
        aspectRatio: { width: 1280, height: 720 },
    }],
}]) {
    return {
        $type: 'app.bsky.embed.record#viewRecord',
        uri: `at://${IGN_DID}/app.bsky.feed.post/3n232pnnc2n2l`,
        cid: 'bafyreigecvd3uumy65ewqkvguszmiakbsxzswp45346fauhckomg6r5azq',
        author: { did: IGN_DID, handle: 'ign.com', displayName: 'IGN' },
        value: {
            $type: 'app.bsky.feed.post',
            text: 'Ocarina of Time Remake Players are stunned to find out that a Family Guy meme works to summon Epona.',
            createdAt: '2026-11-11T23:01:01.441Z',
        },
        embeds,
    };
}

function perryQuotePost(embed: unknown = {
    $type: 'app.bsky.embed.recordWithMedia#view',
    media: blueskyVideoView(PERRY_DID, PERRY_VIDEO_CID, 720, 1280),
    record: { record: ignQuotedRecord() },
}) {
    return {
        uri: `at://${PERRY_DID}/app.bsky.feed.post/3n24qxsnkfs2k`,
        cid: 'bafyreiperry',
        author: {
            did: PERRY_DID,
            handle: 'perrydotto.net',
            displayName: 'Perrydotto',
            avatar: 'https://cdn.bsky.app/img/avatar/plain/did:plc:24b5qiscvu647kyfrx2lqahv/avatar',
        },
        record: {
            $type: 'app.bsky.feed.post',
            text: 'As a voice actor, I had to test this and, WELL',
            createdAt: '2026-11-12T15:11:57.212Z',
            embed: {
                $type: 'app.bsky.embed.recordWithMedia',
                media: {
                    $type: 'app.bsky.embed.video',
                    aspectRatio: { width: 720, height: 1280 },
                    video: { $type: 'blob', ref: { $link: PERRY_VIDEO_CID }, mimeType: 'video/mp4', size: 4903787 },
                },
                record: {
                    $type: 'app.bsky.embed.record',
                    record: {
                        uri: `at://${IGN_DID}/app.bsky.feed.post/3n232pnnc2n2l`,
                        cid: 'bafyreigecvd3uumy65ewqkvguszmiakbsxzswp45346fauhckomg6r5azq',
                    },
                },
            },
        },
        embed,
        likeCount: 2600,
        repostCount: 1100,
        replyCount: 22,
    };
}

/** Mock the public AppView for the one perrydotto.net post. */
function mockPerryAppView(post: unknown): () => void {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith('/com.atproto.identity.resolveHandle')) {
            return url.searchParams.get('handle') === 'perrydotto.net'
                ? Response.json({ did: PERRY_DID })
                : Response.json({ error: 'InvalidRequest' }, { status: 400 });
        }
        if (url.pathname.endsWith('/app.bsky.feed.getPostThread')
            && url.searchParams.get('uri') === `at://${PERRY_DID}/app.bsky.feed.post/3n24qxsnkfs2k`) {
            return Response.json({ thread: { $type: 'app.bsky.feed.defs#threadViewPost', post } });
        }
        throw new Error('Unexpected request: ' + url);
    };
    return () => { globalThis.fetch = originalFetch; };
}

const PERRY_VIDEO = {
    url: `https://bsky.social/xrpc/com.atproto.sync.getBlob?did=${encodeURIComponent(PERRY_DID)}&cid=${PERRY_VIDEO_CID}`,
    width: 720,
    height: 1280,
    thumbnail: `https://video.bsky.app/watch/${encodeURIComponent(PERRY_DID)}/${PERRY_VIDEO_CID}/thumbnail.jpg`,
};

/**
 * The promoted @GeminiApp post 2123813017855103449 as X returned it in November 2026: empty
 * `legacy.entities`, no `extended_entities`, and its amplify video only inside the
 * `unified_card` binding's JSON string. `bindingValues` picks GraphQL's array form or
 * syndication's keyed-object form.
 */
const GEMINI_VIDEO_MP4 = 'https://video.twimg.com/amplify_video/2123808451096932352/vid/avc1/720x720/e72efwSSozxn23RO.mp4?tag=29';
const GEMINI_VIDEO_THUMBNAIL = 'https://pbs.twimg.com/media/HXlIrQgbkAAHBco.png';
function geminiUnifiedCard(bindingValues: 'array' | 'object'): Record<string, unknown> {
    const mediaKey = '13_2123808451096932352';
    const unifiedCard = JSON.stringify({
        type: 'video_website',
        component_objects: {
            details_1: { type: 'details', data: {
                title: { content: 'Create GIFs in Gemini today', is_rtl: false },
                subtitle: { content: 'google.com', is_rtl: false },
                destination: 'browser_with_docked_media_1',
            } },
            media_1: { type: 'media', data: { id: mediaKey, destination: 'browser_with_docked_media_1' } },
        },
        destination_objects: {
            browser_with_docked_media_1: { type: 'browser_with_docked_media', data: {
                url_data: { url: 'https://gemini.google.com/image', vanity: 'google.com' },
                media_id: mediaKey,
            } },
        },
        components: ['media_1', 'details_1'],
        media_entities: {
            [mediaKey]: {
                id_str: '2123808451096932352',
                media_url_https: GEMINI_VIDEO_THUMBNAIL,
                url: '',
                type: 'video',
                original_info: { width: 720, height: 720 },
                media_key: mediaKey,
                video_info: {
                    aspect_ratio: [1, 1],
                    duration_millis: 36458,
                    variants: [
                        { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/amplify_video/2123808451096932352/pl/AJHYxpHmWr-00oUD.m3u8?tag=29&v=cfc' },
                        { bitrate: 432000, content_type: 'video/mp4', url: 'https://video.twimg.com/amplify_video/2123808451096932352/vid/avc1/320x320/azbZw_R8BZd2Cv-V.mp4?tag=29' },
                        { bitrate: 1280000, content_type: 'video/mp4', url: GEMINI_VIDEO_MP4 },
                        { bitrate: 832000, content_type: 'video/mp4', url: 'https://video.twimg.com/amplify_video/2123808451096932352/vid/avc1/540x540/xvPKk_-KGXi3CNdC.mp4?tag=29' },
                    ],
                },
            },
        },
    });
    const bindings = {
        unified_card: { string_value: unifiedCard, type: 'STRING' },
        card_url: { string_value: 'https://twitter.com', type: 'STRING' },
    };
    return bindingValues === 'array'
        ? { rest_id: 'card://2123813017121071105', legacy: {
            name: 'unified_card',
            url: 'card://2123813017121071105',
            binding_values: Object.entries(bindings).map(([key, value]) => ({ key, value })),
        } }
        : { name: 'unified_card', url: 'card://2123813017121071105', binding_values: bindings };
}

/** The @Tesla post 2124222447855743019 (46.5 s, 16:9): X offers mp4s up to 3840x2160 at 25 Mbps. */
const TESLA_VIDEO_BASE = 'https://video.twimg.com/amplify_video/2124221674111512576';
const TESLA_VIDEO_1080 = `${TESLA_VIDEO_BASE}/vid/avc1/1920x1080/exp2P2D1CbcW1xU7.mp4?tag=29`;
const TESLA_VIDEO_720 = `${TESLA_VIDEO_BASE}/vid/avc1/1280x720/CB-ZGrFnTWyL0d6a.mp4?tag=29`;
const TESLA_VIDEO_4K = `${TESLA_VIDEO_BASE}/vid/avc1/3840x2160/paG-_6HblizxnFgC.mp4?tag=29`;
const TESLA_THUMBNAIL = 'https://pbs.twimg.com/amplify_video_thumb/2124221674111512576/img/tesla.jpg';
const TESLA_VARIANTS = [
    { content_type: 'application/x-mpegURL', url: `${TESLA_VIDEO_BASE}/pl/eczZ0bKF2Zuv5dgC.m3u8?tag=29&v=cfc` },
    { bitrate: 256000, content_type: 'video/mp4', url: `${TESLA_VIDEO_BASE}/vid/avc1/480x270/q3da8s2G4pFdyIbp.mp4?tag=29` },
    { bitrate: 832000, content_type: 'video/mp4', url: `${TESLA_VIDEO_BASE}/vid/avc1/640x360/Y4p4f2zCeQbtzbVf.mp4?tag=29` },
    { bitrate: 2176000, content_type: 'video/mp4', url: TESLA_VIDEO_720 },
    { bitrate: 10368000, content_type: 'video/mp4', url: TESLA_VIDEO_1080 },
    { bitrate: 25128000, content_type: 'video/mp4', url: TESLA_VIDEO_4K },
];
function teslaVideoMedia(): Record<string, unknown> {
    return {
        type: 'video',
        media_url_https: TESLA_THUMBNAIL,
        original_info: { width: 3840, height: 2160 },
        video_info: { aspect_ratio: [16, 9], duration_millis: 46506, variants: TESLA_VARIANTS },
    };
}

const env: Env = {
    SITE_NAME: 'FixEmbed',
    BRANDING_NAME: 'FixEmbed',
    EMBED_DOMAIN: 'fixembed.app',
    ENABLE_CACHE: 'false',
    CACHE_TTL: '3600',
};

async function topGgSignature(body: string, secret: string, timestamp: number): Promise<string> {
    const key = await crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
    );
    const signature = await crypto.subtle.sign(
        'HMAC',
        key,
        new TextEncoder().encode(`${timestamp}.${body}`),
    );
    return `t=${timestamp},v1=${[...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

async function signedRelayResponse(payload: unknown, secret: string): Promise<Response> {
    const body = JSON.stringify(payload);
    const key = await crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
    );
    const signature = await crypto.subtle.sign(
        'HMAC',
        key,
        new TextEncoder().encode(body),
    );
    const hex = [...new Uint8Array(signature)]
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('');
    return new Response(body, {
        status: 200,
        headers: {
            'Content-Type': 'application/json',
            'X-FixEmbed-Signature': `v1=${hex}`,
        },
    });
}

const tests: TestCase[] = [
    ...routeTests,
    ...redditVideoTests,
    ...twitterBroadcastTests,
    {
        name: 'createTimeoutBudget caps provider time against one shared deadline',
        run: () => {
            let now = 1000;
            const remaining = createTimeoutBudget(3500, () => now);

            assert.equal(remaining(2200), 2200);
            now = 4000;
            assert.equal(remaining(2200), 500);
            now = 5000;
            assert.equal(remaining(2200), 1);
        },
    },
    {
        name: 'extractPostTimestampFromHtml recognizes bounded platform publication fields',
        run: () => {
            assert.equal(
                extractPostTimestampFromHtml('<script>{"datePublished":"2026-06-19T16:00:00-07:00"}</script>'),
                '2026-06-19T23:00:00.000Z',
            );
            assert.equal(
                extractPostTimestampFromHtml('&quot;created_timestamp&quot;:1717690529477'),
                '2024-06-06T16:15:29.477Z',
            );
            assert.equal(
                extractPostTimestampFromHtml('<script>{"pubdate":1743681148}</script>'),
                '2025-04-03T11:52:28.000Z',
            );
            assert.equal(
                extractPostTimestampFromHtml('<meta content=2025-04-03T19:52:28+08:00 name=pubdate property=article:published_time>'),
                '2025-04-03T11:52:28.000Z',
            );
            assert.equal(
                extractPostTimestampFromHtml('<meta property="og:image" content="https://i.pximg.net/img.jpg?mdate=1665435823">'),
                '2022-10-10T21:03:43.000Z',
            );
            assert.equal(
                extractPostTimestampFromHtml('https://i.pximg.net/img-original/img/2022/10/11/06/03/43/101844438_p0.png'),
                '2022-10-10T21:03:43.000Z',
            );
            assert.equal(
                deriveMetaShortcodeTimestamp('Cu8M4wXLZQx'),
                '2023-07-21T01:16:38.791Z',
            );
            assert.equal(deriveMetaShortcodeTimestamp('Resolved123'), undefined);
            assert.equal(deriveMetaShortcodeTimestamp('not valid!'), undefined);
            assert.equal(extractPostTimestampFromHtml('timestamp="1784202091997"'), undefined);
        },
    },
    {
        name: 'threadsHandler preserves full post text and creator identity metadata',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                if (String(input) === 'https://www.threads.net/@creator') {
                    return new Response(`
                        <meta property="og:image" content="https://scontent.example.cdninstagram.com/avatar.jpg?stp=dst-jpg_s640x640_tt6&amp;s=signed">
                    `, { status: 200, headers: { 'Content-Type': 'text/html' } });
                }
                return new Response(JSON.stringify({
                    data: { data: { edges: [{ node: { thread_items: [{ post: {
                        code: 'ABC123',
                        user: {
                            username: 'creator',
                            profile_pic_url: 'https://scontent.example.cdninstagram.com/avatar.jpg?stp=dst-jpg_s150x150_tt6&amp;s=signed',
                        },
                        caption: { text: 'A full Threads post that should remain intact.' },
                        taken_at: 1783969200,
                        like_count: 1200,
                        text_post_app_info: { direct_reply_count: 34 },
                        image_versions2: { candidates: [{ url: 'https://cdn.example/post.jpg' }] },
                    } }] } }] } },
                }), { status: 200 });
            };

            try {
                const response = await threadsHandler.handle(
                    'https://www.threads.net/@creator/post/ABC123',
                    env,
                );
                assert.equal(response.success, true);
                assert.equal(response.data?.caption, 'A full Threads post that should remain intact.');
                assert.equal(response.data?.authorName, 'creator');
                assert.equal(response.data?.authorHandle, '@creator');
                assert.equal(response.data?.timestamp, '2026-07-13T19:00:00.000Z');
                assert.equal(
                    response.data?.authorAvatar,
                    'https://scontent.example.cdninstagram.com/avatar.jpg?stp=dst-jpg_s150x150_tt6&s=signed',
                );
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'threadsHandler resolves share URLs through Threads before rendering',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const shareUrl = 'https://www.threads.com/share/_v5BysoKj/';
            const canonicalUrl = 'https://www.threads.com/@strqwberrypannacotta/post/DbYQjA_FJhN?xmt=tracking';
            const requested: string[] = [];
            globalThis.fetch = async (input) => {
                const requestUrl = String(input);
                requested.push(requestUrl);
                if (requestUrl === shareUrl) {
                    return new Response(null, {
                        status: 302,
                        headers: { Location: canonicalUrl },
                    });
                }
                if (requestUrl === 'https://www.threads.net/api/graphql') {
                    return Response.json({
                        data: { data: { edges: [{ node: { thread_items: [{ post: {
                            code: 'DbYQjA_FJhN',
                            user: {
                                username: 'strqwberrypannacotta',
                                profile_pic_url: 'https://scontent.example.cdninstagram.com/avatar.jpg?stp=dst-jpg_s150x150_tt6&s=signed',
                            },
                            caption: { text: 'Resolved Threads share post.' },
                            like_count: 328,
                            text_post_app_info: { direct_reply_count: 28 },
                        } }] } }] } },
                    });
                }
                throw new Error(`Unexpected fetch: ${requestUrl}`);
            };

            try {
                assert.equal(findHandler(shareUrl), threadsHandler);
                const response = await threadsHandler.handle(shareUrl, env);

                assert.equal(response.success, true);
                assert.equal(response.data?.caption, 'Resolved Threads share post.');
                assert.equal(
                    response.data?.url,
                    'https://www.threads.net/@strqwberrypannacotta/post/DbYQjA_FJhN',
                );
                assert.deepEqual(requested, [
                    shareUrl,
                    'https://www.threads.net/api/graphql',
                ]);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'threadsHandler rejects share redirects outside Threads',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const shareUrl = 'https://www.threads.com/share/_v5BysoKj/';
            const requested: string[] = [];
            globalThis.fetch = async (input) => {
                requested.push(String(input));
                return new Response(null, {
                    status: 302,
                    headers: { Location: 'https://attacker.example/post/DbYQjA_FJhN' },
                });
            };

            try {
                const response = await threadsHandler.handle(shareUrl, env);

                assert.equal(response.success, false);
                assert.equal(response.error, 'Invalid Threads share redirect');
                assert.deepEqual(requested, [shareUrl]);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'threadsHandler preserves a trusted signed GraphQL avatar without fetching the profile page',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            let graphqlSignal: AbortSignal | null | undefined;
            globalThis.fetch = async (input, init) => {
                const url = String(input);
                requested.push(url);
                if (url === 'https://www.threads.net/api/graphql') {
                    graphqlSignal = init?.signal;
                    return Response.json({
                        data: { data: { edges: [{ node: { thread_items: [{ post: {
                            code: 'DDKltrOTjJl',
                            user: {
                                username: 'threads',
                                profile_pic_url: 'https://scontent.example.cdninstagram.com/avatar.jpg?stp=dst-jpg_s150x150_tt6&ccb=1-7&oh=signed',
                            },
                            caption: { text: 'A current public Threads post.' },
                        } }] } }] } },
                    });
                }
                return new Response('<meta property="og:image" content="https://scontent.example.cdninstagram.com/avatar.jpg?stp=dst-jpg_s640x640_tt6">');
            };

            try {
                const response = await threadsHandler.handle(
                    'https://www.threads.com/@threads/post/DDKltrOTjJl',
                    env,
                );
                assert.equal(response.success, true);
                assert.deepEqual(requested, ['https://www.threads.net/api/graphql']);
                assert.equal(graphqlSignal instanceof AbortSignal, true);
                assert.equal(
                    response.data?.authorAvatar,
                    'https://scontent.example.cdninstagram.com/avatar.jpg?stp=dst-jpg_s150x150_tt6&ccb=1-7&oh=signed',
                );
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'threadsHandler recovers publication time from the post shortcode',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url === 'https://www.threads.net/@creator') {
                    return new Response('<meta property="og:image" content="https://scontent.example.cdninstagram.com/avatar.jpg">');
                }
                return Response.json({
                    data: { data: { edges: [{ node: { thread_items: [{ post: {
                        code: 'Cu8M4wXLZQx',
                        user: { username: 'creator' },
                        caption: { text: 'A timestamp recovery post.' },
                    } }] } }] } },
                });
            };
            try {
                const response = await threadsHandler.handle(
                    'https://www.threads.net/@creator/post/Cu8M4wXLZQx',
                    env,
                );
                assert.equal(response.data?.timestamp, '2023-07-21T01:16:38.791Z');
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'threadsHandler keeps shortcode time when GraphQL falls back to oEmbed',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url === 'https://www.threads.net/api/graphql') {
                    return Response.json({ data: { data: { edges: [] } } });
                }
                if (url.includes('threads.net/oembed/')) {
                    return Response.json({ author_name: 'zuck', title: 'An older thread' });
                }
                if (url === 'https://www.threads.net/@zuck') {
                    return new Response('<meta property="og:image" content="https://cdn.example/avatar.jpg">');
                }
                throw new Error(`Unexpected request: ${url}`);
            };
            try {
                const response = await threadsHandler.handle(
                    'https://www.threads.net/@zuck/post/Cu8M4wXLZQx',
                    env,
                );
                assert.equal(response.source, 'first-party');
                assert.equal(response.data?.timestamp, '2023-07-21T01:16:38.791Z');
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'normalizeTwitterWebsiteCard preserves link preview metadata',
        run: () => {
            const websiteCard = normalizeTwitterWebsiteCard({
                legacy: {
                    name: 'summary_large_image',
                    binding_values: [
                        { key: 'title', value: { string_value: 'Linked story' } },
                        { key: 'description', value: { string_value: 'Story description' } },
                        { key: 'domain', value: { string_value: 'example.com' } },
                        { key: 'card_url', value: { string_value: 'https://example.com/story' } },
                        { key: 'summary_photo_image_large', value: { image_value: { url: 'https://example.com/story.jpg' } } },
                    ],
                },
            });
            assert.deepEqual(websiteCard, {
                title: 'Linked story',
                description: 'Story description',
                domain: 'example.com',
                url: 'https://example.com/story',
                image: 'https://example.com/story.jpg',
            });
        },
    },
    {
        name: 'normalizeEmbedLayout promotes post text when the title repeats the creator',
        run: () => {
            const normalized = normalizeEmbedLayout({
                title: 'brooke_annm',
                description: 'Your annual reminder that Costco is an F1 ticket plug',
                url: 'https://www.instagram.com/reel/example/',
                siteName: 'FixEmbed • Instagram',
                authorName: '@brooke_annm',
                platform: 'instagram',
            });

            assert.equal(normalized.authorName, '@brooke_annm');
            assert.equal(normalized.title, 'Your annual reminder that Costco is an F1 ticket plug');
            assert.equal(normalized.description, '');
        },
    },
    {
        name: 'normalizeEmbedLayout preserves distinct titles and descriptions',
        run: () => {
            const normalized = normalizeEmbedLayout({
                title: 'A useful video',
                description: 'A separate summary of the video.',
                url: 'https://www.youtube.com/watch?v=example',
                siteName: 'FixEmbed • YouTube',
                authorName: 'Creator',
                platform: 'youtube',
            });

            assert.equal(normalized.title, 'A useful video');
            assert.equal(normalized.description, 'A separate summary of the video.');
        },
    },
    {
        name: 'normalizeEmbedLayout preserves the classic X handle and body layout',
        run: () => {
            const normalized = normalizeEmbedLayout({
                title: '@BerntBornich',
                description: 'Introducing NEO\'s 25 Degrees of Freedom.',
                url: 'https://x.com/BerntBornich/status/example',
                siteName: 'FixEmbed • Twitter',
                authorName: 'Bernt Bornich',
                authorHandle: '@BerntBornich',
                platform: 'twitter',
            });

            assert.equal(normalized.title, '@BerntBornich');
            assert.equal(normalized.description, 'Introducing NEO\'s 25 Degrees of Freedom.');
        },
    },
    {
        name: 'cleanUrl removes tracking params but preserves the canonical path',
        run: () => {
            const cleaned = cleanUrl('https://x.com/example/status/1234567890?s=20&t=abc&utm_source=discord&keep=1');
            assert.equal(cleaned, 'https://x.com/example/status/1234567890?keep=1');
        },
    },
    {
        name: 'parseTwitterUrl supports both native and alternative Twitter domains',
        run: () => {
            assert.deepEqual(
                parseTwitterUrl('https://x.com/openai/status/1234567890'),
                { username: 'openai', tweetId: '1234567890' },
            );

            assert.deepEqual(
                parseTwitterUrl('https://vxtwitter.com/openai/status/1234567890'),
                { username: 'openai', tweetId: '1234567890' },
            );
        },
    },
    {
        name: 'parseInstagramUrl detects posts, reels, and stories',
        run: () => {
            assert.deepEqual(
                parseInstagramUrl('https://www.instagram.com/p/CuE2WN4oKyR/?img_index=1'),
                { shortcode: 'CuE2WN4oKyR', type: 'post' },
            );

            assert.deepEqual(
                parseInstagramUrl('https://instagram.com/reel/C7abc123xyz/?utm_source=ig_web_copy_link'),
                { shortcode: 'C7abc123xyz', type: 'reel' },
            );

            assert.deepEqual(
                parseInstagramUrl('https://instagram.com/reels/C7abc123xyz/'),
                { shortcode: 'C7abc123xyz', type: 'reel' },
            );

            assert.deepEqual(
                parseInstagramUrl('https://www.instagram.com/stories/exampleuser/31415926535/'),
                { shortcode: '31415926535', type: 'story' },
            );
        },
    },
    {
        name: 'parseRedditUrl and parseBlueskyUrl extract identifiers',
        run: () => {
            assert.deepEqual(
                parseRedditUrl('https://www.reddit.com/r/programming/comments/abc123/example_post/'),
                { subreddit: 'programming', postId: 'abc123' },
            );

            assert.deepEqual(
                parseBlueskyUrl('https://bsky.app/profile/bsky.app/post/3lb5u6adjs22t'),
                { handle: 'bsky.app', postId: '3lb5u6adjs22t', origin: 'https://bsky.app' },
            );

            assert.deepEqual(
                parseBlueskyUrl('https://bskyx.app/profile/example.bsky.social/post/3lask667wfj2b'),
                { handle: 'example.bsky.social', postId: '3lask667wfj2b', origin: 'https://bsky.app' },
            );
        },
    },
    {
        name: 'Bluesky embeds preserve the full post text',
        run: () => {
            const text = 'a'.repeat(300);
            assert.deepEqual(buildBlueskyContent(text, 'example.bsky.social'), {
                title: '@example.bsky.social',
                description: text,
            });
        },
    },
    {
        name: 'truncateText only adds an ellipsis when text exceeds the limit',
        run: () => {
            assert.equal(truncateText('short text', 20), 'short text');
            assert.equal(truncateText('abcdefghijklmnopqrstuvwxyz', 10), 'abcdefg...');
        },
    },
    {
        name: 'findHandler resolves each supported platform route',
        run: () => {
            assert.equal(findHandler('https://x.com/openai/status/123')?.name, 'twitter');
            assert.equal(findHandler('https://www.instagram.com/p/CuE2WN4oKyR/')?.name, 'instagram');
            assert.equal(findHandler('https://www.reddit.com/r/programming/comments/abc123/example/')?.name, 'reddit');
            assert.equal(findHandler('https://www.threads.net/@zuck/post/Cu8M4wXLZQx')?.name, 'threads');
            assert.equal(findHandler('https://www.threads.net/t/Cu8M4wXLZQx')?.name, 'threads');
            assert.equal(findHandler('https://bsky.app/profile/bsky.app/post/3lb5u6adjs22t')?.name, 'bluesky');
            assert.equal(findHandler('https://bskyx.app/profile/example.bsky.social/post/3lask667wfj2b')?.name, 'bluesky');
            assert.equal(findHandler('https://www.pixiv.net/en/artworks/101844438')?.name, 'pixiv');
            assert.equal(findHandler('https://www.bilibili.com/video/BV1xx411c7mD')?.name, 'bilibili');
            assert.equal(findHandler('https://www.youtube.com/watch?v=dQw4w9WgXcQ')?.name, 'youtube');
            assert.equal(findHandler('https://pin.it/CjGnCP20L')?.name, 'pinterest');
            assert.equal(findHandler('https://www.pinterest.com/pin/424605071145119869/')?.name, 'pinterest');
            assert.equal(findHandler('https://www.tiktok.com/@creator/video/7421234567890123456')?.name, 'tiktok');
            assert.equal(findHandler('https://changes.tumblr.com/post/817972810553196544/may-2026')?.name, 'tumblr');
            assert.equal(findHandler('https://www.tumblr.com/changes/817972810553196544/may-2026')?.name, 'tumblr');
            assert.equal(findHandler('https://clips.twitch.tv/GoodGoodWaffleTwitchRaid')?.name, 'twitch');
            assert.equal(findHandler('https://www.twitch.tv/videos/2819823618')?.name, 'twitch');
            assert.equal(findHandler('https://www.twitch.tv/twitch')?.name, 'twitch');
        },
    },
    {
        name: 'tiktokHandler resolves vt short links through TikTok mobile redirects',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input, init) => {
                const requested = String(input);
                if (requested === 'https://vt.tiktok.com/ZS4AGvTSJ/') {
                    assert.equal(init?.redirect, 'manual');
                    return new Response(null, {
                        status: 301,
                        headers: {
                            Location: 'https://m.tiktok.com/v/7667963251073797398.html?_t=example',
                        },
                    });
                }
                if (requested === 'https://www.tiktok.com/@/video/7667963251073797398') {
                    return new Response(`
                        <script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">
                        {
                            "__DEFAULT_SCOPE__": {
                                "webapp.video-detail": {
                                    "itemInfo": {
                                        "itemStruct": {
                                            "id": "7667963251073797398",
                                            "desc": "How would a medieval peasant react to the internet?",
                                            "author": {
                                                "uniqueId": "miscellaneousness0",
                                                "nickname": "Miscellaneousness",
                                                "avatarLarger": "https://p16-sign.tiktokcdn-us.com/avatar.jpeg"
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        </script>
                    `, { headers: { 'Content-Type': 'text/html' } });
                }
                if (requested.startsWith('https://www.tiktok.com/oembed?url=')) {
                    return Response.json({
                        title: 'How would a medieval peasant react to the internet?',
                        author_name: 'Miscellaneousness',
                        author_unique_id: 'miscellaneousness0',
                        thumbnail_url: 'https://p16-sign.tiktokcdn-us.com/cover.jpeg',
                    });
                }
                const fxTikTokPage = requested.match(
                    /^https:\/\/www\.tnktok\.com\/api\/v1\/statuses\/7667963251073797398(?:\?page=(\d+))?$/,
                );
                if (fxTikTokPage) {
                    const page = Number(fxTikTokPage[1] || 1);
                    const firstImage = (page - 1) * 4 + 1;
                    return Response.json({
                        id: page === 1
                            ? '7667963251073797398'
                            : `7667963251073797398page${page}`,
                        url: `https://tiktok.com/@miscellaneousness0/video/7667963251073797398?page=${page}`,
                        account: {
                            username: 'miscellaneousness0',
                            display_name: 'Miscellaneousness',
                            avatar: 'https://offload.tnktok.com/generate/pfp/6804909377000358917',
                        },
                        media_attachments: Array.from({ length: 4 }, (_, index) => {
                            const imageNumber = firstImage + index;
                            return {
                                type: 'image',
                                url: `https://offload.tnktok.com/generate/image/7667963251073797398/${imageNumber}`,
                                description: `Image (${imageNumber} of 25)`,
                            };
                        }),
                    });
                }
                assert.fail(`Unexpected TikTok request: ${requested}`);
            };
            try {
                const response = await tiktokHandler.handle(
                    'https://vt.tiktok.com/ZS4AGvTSJ/',
                    env,
                );
                assert.equal(response.success, true);
                assert.equal(response.source, 'fallback');
                assert.equal(response.data?.authorHandle, '@miscellaneousness0');
                assert.equal(
                    response.data?.url,
                    'https://www.tiktok.com/@miscellaneousness0/video/7667963251073797398',
                );
                assert.equal(response.data?.images?.length, 25);
                assert.equal(
                    response.data?.images?.[0],
                    'https://offload.tnktok.com/generate/image/7667963251073797398/1',
                );
                assert.equal(
                    response.data?.images?.[24],
                    'https://offload.tnktok.com/generate/image/7667963251073797398/25',
                );
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'tiktokHandler combines first-party metadata with stable FxTikTok media',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                const requested = String(input);
                if (requested === 'https://www.tnktok.com/api/v1/statuses/7421234567890123456') {
                    return Response.json({
                        id: '7421234567890123456',
                        url: 'https://tiktok.com/@creator/video/7421234567890123456',
                        created_at: '2024-07-16T12:30:00.000Z',
                        account: {
                            username: 'creator',
                            display_name: 'Creator Name',
                            avatar: 'https://offload.tnktok.com/generate/pfp/creator',
                        },
                        media_attachments: [{
                            type: 'video',
                            url: 'https://offload.tnktok.com/generate/video/7421234567890123456',
                            preview_url: 'https://offload.tnktok.com/generate/cover/7421234567890123456',
                            meta: { original: { width: 576, height: 1024 } },
                        }],
                    });
                }
                if (requested.startsWith('https://www.tiktok.com/oembed?url=')) {
                    return Response.json({
                        title: 'A complete TikTok caption #example',
                        author_name: 'Creator Name',
                        author_url: 'https://www.tiktok.com/@creator',
                        author_unique_id: 'creator',
                        thumbnail_url: 'https://p16-sign.tiktokcdn-us.com/cover.jpeg',
                        thumbnail_width: 576,
                        thumbnail_height: 1024,
                    });
                }
                assert.equal(
                    requested,
                    'https://www.tiktok.com/@creator/video/7421234567890123456',
                );
                return new Response(`
                    <script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">
                    {
                        "__DEFAULT_SCOPE__": {
                            "webapp.video-detail": {
                                "itemInfo": {
                                    "itemStruct": {
                                        "id": "7421234567890123456",
                                        "desc": "A complete TikTok caption #example",
                                        "createTime": "1721133000",
                                        "video": {
                                            "width": 576,
                                            "height": 1024,
                                            "duration": 14,
                                            "cover": "https://p16-sign.tiktokcdn-us.com/cover.jpeg",
                                            "playAddr": "https://v16-webapp-prime.us.tiktok.com/video.mp4"
                                        },
                                        "author": {
                                            "uniqueId": "creator",
                                            "nickname": "Creator Name",
                                            "avatarLarger": "https://p16-sign.tiktokcdn-us.com/avatar.jpeg"
                                        },
                                        "stats": {
                                            "diggCount": 25500000,
                                            "commentCount": 251400,
                                            "shareCount": 3300000,
                                            "playCount": 50000000
                                        },
                                        "warnInfo": []
                                    }
                                }
                            }
                        }
                    }
                    </script>
                `, { headers: { 'Content-Type': 'text/html' } });
            };
            try {
                const response = await tiktokHandler.handle(
                    'https://www.tiktok.com/@creator/video/7421234567890123456',
                    env,
                );
                assert.equal(response.success, true);
                assert.equal(response.source, 'fallback');
                assert.equal(response.data?.authorName, 'Creator Name');
                assert.equal(response.data?.authorHandle, '@creator');
                assert.equal(response.data?.authorAvatar, 'https://p16-sign.tiktokcdn-us.com/avatar.jpeg');
                assert.equal(
                    response.data?.image,
                    'https://offload.tnktok.com/generate/cover/7421234567890123456',
                );
                assert.equal(response.data?.description, 'A complete TikTok caption #example');
                assert.equal(
                    response.data?.video?.url,
                    'https://offload.tnktok.com/generate/video/7421234567890123456',
                );
                assert.equal(response.data?.stats, '❤️ 25.5M  💬 251.4K  🔁 3.3M');
                assert.equal(response.data?.timestamp, '2024-07-16T12:30:00.000Z');
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'tiktokHandler recovers a missing post avatar from the first-party profile page',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                const requested = String(input);
                if (requested.startsWith('https://www.tiktok.com/oembed?url=')) {
                    return Response.json({
                        title: 'A TikTok caption',
                        author_name: 'Creator Name',
                        author_unique_id: 'creator',
                        thumbnail_url: 'https://p16-sign.tiktokcdn-us.com/cover.jpeg',
                    });
                }
                if (requested === 'https://www.tiktok.com/@creator') {
                    return new Response(`
                        <script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">
                        {
                            "__DEFAULT_SCOPE__": {
                                "webapp.user-detail": {
                                    "userInfo": {
                                        "user": {
                                            "uniqueId": "creator",
                                            "avatarLarger": "https://p16-sign.tiktokcdn-us.com/profile.jpeg"
                                        }
                                    }
                                }
                            }
                        }
                        </script>
                    `, { headers: { 'Content-Type': 'text/html' } });
                }
                assert.equal(
                    requested,
                    'https://www.tiktok.com/@creator/video/7421234567890123456',
                );
                return new Response(`
                    <script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">
                    {
                        "__DEFAULT_SCOPE__": {
                            "webapp.video-detail": {
                                "itemInfo": {
                                    "itemStruct": {
                                        "id": "7421234567890123456",
                                        "desc": "A TikTok caption",
                                        "createTime": "1721133000",
                                        "video": {
                                            "width": 576,
                                            "height": 1024,
                                            "duration": 14,
                                            "cover": "https://p16-sign.tiktokcdn-us.com/cover.jpeg",
                                            "playAddr": "https://v16-webapp-prime.us.tiktok.com/video.mp4"
                                        },
                                        "author": {
                                            "uniqueId": "creator",
                                            "nickname": "Creator Name"
                                        }
                                    }
                                }
                            }
                        }
                    }
                    </script>
                `, { headers: { 'Content-Type': 'text/html' } });
            };
            try {
                const response = await tiktokHandler.handle(
                    'https://www.tiktok.com/@creator/video/7421234567890123456',
                    env,
                );
                assert.equal(response.success, true);
                assert.equal(response.source, 'first-party');
                assert.equal(
                    response.data?.authorAvatar,
                    'https://p16-sign.tiktokcdn-us.com/profile.jpeg',
                );
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'tiktokHandler uses bounded FxTikTok ActivityPub only as an emergency fallback',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                const requested = String(input);
                if (requested === 'https://www.tnktok.com/api/v1/statuses/7421234567890123456') {
                    return Response.json({
                        id: '7421234567890123456',
                        url: 'https://tiktok.com/@creator/video/7421234567890123456',
                        created_at: '2024-07-16T12:30:00.000Z',
                        content: '<b>❤️ 25.5M  💬 251.4K  🔁 3.3M</b>',
                        spoiler_text: 'Plot twist',
                        account: {
                            username: 'creator',
                            display_name: 'Creator Name',
                            url: 'https://www.tiktok.com/@creator',
                            avatar: 'https://offload.tnktok.com/generate/avatar/creator',
                        },
                        media_attachments: [{
                            type: 'video',
                            url: 'https://offload.tnktok.com/generate/video/7421234567890123456',
                            preview_url: 'https://offload.tnktok.com/generate/cover/7421234567890123456',
                            meta: { original: { width: 576, height: 1024 } },
                        }],
                    });
                }
                return new Response('unavailable', { status: 403 });
            };
            try {
                const response = await tiktokHandler.handle(
                    'https://www.tiktok.com/@creator/video/7421234567890123456',
                    env,
                );
                assert.equal(response.success, true);
                assert.equal(response.source, 'fallback');
                assert.equal(response.data?.authorAvatar, 'https://offload.tnktok.com/generate/avatar/creator');
                assert.equal(
                    response.data?.video?.url,
                    'https://offload.tnktok.com/generate/video/7421234567890123456',
                );
                assert.equal(response.data?.stats, '❤️ 25.5M 💬 251.4K 🔁 3.3M');
                assert.equal(response.data?.sensitive, true);
                assert.deepEqual(response.data?.sensitivityTypes, ['spoiler']);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'tiktokHandler rejects FxTikTok activity with mismatched creator identity',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                const requested = String(input);
                if (requested === 'https://www.tnktok.com/api/v1/statuses/7421234567890123456') {
                    return Response.json({
                        id: '7421234567890123456',
                        url: 'https://tiktok.com/@creator/video/7421234567890123456',
                        account: {
                            username: 'impostor',
                            display_name: 'Impostor',
                            avatar: 'https://offload.tnktok.com/generate/avatar/impostor',
                        },
                        media_attachments: [{
                            type: 'video',
                            url: 'https://offload.tnktok.com/generate/video/7421234567890123456',
                        }],
                    });
                }
                return new Response('unavailable', { status: 403 });
            };
            try {
                const response = await tiktokHandler.handle(
                    'https://www.tiktok.com/@creator/video/7421234567890123456',
                    env,
                );
                assert.equal(response.success, false);
                assert.equal(response.redirect, 'https://www.tiktok.com/@creator/video/7421234567890123456');
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'tumblrHandler selects the exact blog and string post ID for caption, counts, avatar and publication',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const id = '823154073429852160';
            const avatar = 'https://64.media.tumblr.com/avatar.pnj';
            const post = {
                id, idString: id, blogName: 'lemonsweet',
                blog: { name: 'lemonsweet', avatar: [{ url: 'https://evil.example/avatar.png' }, { url: avatar }] },
                timestamp: 1785020898, updated: 1790000000,
                content: [{ type: 'video' }, { type: 'text', text: 'My nephew sent me this video ' }],
                replyCount: 19, reblogCount: 2838, likeCount: 5005, noteCount: 7862,
            };
            const decoy = { ...post, timestamp: 1, likeCount: 999, summary: 'Wrong post with 999 notes' };
            const others = [
                { ...decoy, id: '823154073429852161', idString: '823154073429852161' },
                { ...decoy, id: Number(id), idString: undefined },
                { ...decoy, blogName: 'other', blog: { name: 'other', avatar: [{ url: avatar }] } },
            ];
            const state = (objects: unknown[]) => JSON.stringify({ PeeprRoute: { initialTimeline: { objects } } });
            let json = state([...others, post]);
            globalThis.fetch = async () => new Response(`
                <meta content="💬 19  🔁 2838  ❤️ 5005 · Fallback caption" property="og:description">
                <script type="application/json" id="___INITIAL_STATE___">${json}</script>`);
            const url = `https://www.tumblr.com/lemonsweet/${id}`;
            try {
                const { data } = await tumblrHandler.handle(url, env);
                assert.equal(data?.authorAvatar, avatar);
                assert.equal(data?.timestamp, '2026-07-25T23:08:18.000Z');
                assert.equal(data?.description, 'My nephew sent me this video');
                assert.equal(data?.stats, '💬 19  🔁 2,838  ❤️ 5,005');
                for (const fallback of [state(others), '{broken', state([{
                    ...post, timestamp: null, blog: { name: 'lemonsweet', avatar: [{ url: 'https://media.tumblr.com.evil.example/a.jpg' }] },
                    content: [], replyCount: -1, likeCount: '999', reblogCount: null, noteCount: null,
                }])]) {
                    json = fallback;
                    const result = await tumblrHandler.handle(url, env);
                    assert.equal(result.data?.authorAvatar, undefined);
                    assert.equal(result.data?.timestamp, undefined);
                    assert.equal(result.data?.description, 'Fallback caption');
                    assert.equal(result.data?.stats, undefined);
                }
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'tumblrHandler returns the requested MP4 and poster for both permalink forms',
        run: async () => {
            const www = 'https://www.tumblr.com/lemonsweet/823154073429852160/my-nephew-sent-me-this-video-he-made-and-i-have-no';
            const blog = 'https://lemonsweet.tumblr.com/post/823154073429852160/my-nephew-sent-me-this-video-he-made-and-i-have-no';
            const video = 'https://64.media.tumblr.com/post/s720/clip.mov';
            const poster = 'https://44.media.tumblr.com/post/frame.jpg';
            const originalFetch = globalThis.fetch;
            let head = `
                <meta content="${www}" property="og:url">
                <meta content="19 replies · My nephew sent me this video" property="og:description">
                <meta content="${video}" property="og:video">
                <meta content="video/mp4" property="og:video:type">
                <meta content="1440" property="og:video:width">
                <meta content="1080" property="og:video:height">
                <meta content="${poster}" property="og:image">`;
            globalThis.fetch = async (input) => String(input) === blog
                ? new Response(null, { status: 302, headers: { Location: www } })
                : new Response(`<head>${head}</head><body>
                    <article class="post"><video><source src="https://64.media.tumblr.com/other.mp4"></video></article>
                </body>`);
            try {
                for (const url of [www, blog]) {
                    const { data } = await tumblrHandler.handle(url, env);
                    assert.deepEqual(data?.video, { url: video, width: 1440, height: 1080, thumbnail: poster });
                    assert.equal(data?.image, poster);
                    assert.equal(data?.images, undefined);
                    assert.equal(data?.description, '19 replies · My nephew sent me this video');
                }
                const valid = head;
                head = valid.replace(poster, 'https://untrusted.example/poster.jpg').replace('.mov', '.mp4');
                const direct = await tumblrHandler.handle(blog, env);
                assert.equal(direct.data?.video?.url, video.replace('.mov', '.mp4'));
                assert.equal(direct.data?.video?.thumbnail, undefined);
                assert.equal(direct.data?.image, undefined);
                for (const invalid of [
                    valid.replace(www, www.replace('823154073429852160', '123')),
                    valid.replace(www, www.replace('lemonsweet', 'otherblog')),
                    valid.replace(video, 'https://64.media.tumblr.com.evil.example/clip.mp4'),
                    valid.replace(video, 'http://64.media.tumblr.com/clip.mp4'),
                    valid.replace(video, 'https://64.media.tumblr.com/player.html'),
                    valid.replace('video/mp4', 'text/html'),
                    valid + '<meta content="adult" name="rating">',
                    valid + '<script>{"isAdult":true}</script>',
                    valid + '<script>{"shouldBlur":true}</script>',
                    '',
                ]) {
                    head = invalid;
                    const { data } = await tumblrHandler.handle(www, env);
                    assert.ok(data);
                    if (head) assert.equal(data.description, '19 replies · My nephew sent me this video');
                    assert.equal(data.video, undefined);
                    assert.equal(data.image, undefined);
                    assert.equal(data.images, undefined);
                }
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'tumblrHandler preserves JSON-LD identity text gallery notes and timestamp',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                assert.equal(
                    String(input),
                    'https://changes.tumblr.com/post/817972810553196544/may-2026',
                );
                return new Response(`
                    <meta property="og:title" content="May, 2026">
                    <meta property="og:description" content="A complete Tumblr post summary.">
                    <a class="post-notes">887 notes</a>
                    <article class="post">
                        <img data-orig-src="https://64.media.tumblr.com/first.jpg">
                        <img src="https://64.media.tumblr.com/second.jpg">
                    </article>
                    <script type="application/ld+json">
                    {
                        "@type": "SocialMediaPosting",
                        "datePublished": "2026-05-29T18:34:20+00:00",
                        "keywords": ["writing", "classics", "jokes"],
                        "author": {
                            "name": "changes",
                            "url": "https://changes.tumblr.com/",
                            "image": {"url": "https://64.media.tumblr.com/avatar.pnj"}
                        },
                        "articleBody": "A complete Tumblr post summary."
                    }
                    </script>
                `, { headers: { 'Content-Type': 'text/html' } });
            };
            try {
                const response = await tumblrHandler.handle(
                    'https://changes.tumblr.com/post/817972810553196544/may-2026',
                    env,
                );
                assert.equal(response.success, true);
                assert.equal(response.data?.authorHandle, '@changes');
                assert.equal(response.data?.authorAvatar, 'https://64.media.tumblr.com/avatar.pnj');
                assert.equal(response.data?.timestamp, '2026-05-29T18:34:20.000Z');
                assert.equal(response.data?.context, '#writing #classics #jokes');
                assert.equal(response.data?.stats, '📝 887 notes');
                assert.deepEqual(response.data?.images, [
                    'https://64.media.tumblr.com/first.jpg',
                    'https://64.media.tumblr.com/second.jpg',
                ]);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'tumblrHandler prefers the complete themed post body and high-resolution media',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const bodyPadding = 'Full body detail. '.repeat(140);
            globalThis.fetch = async (input) => {
                assert.equal(
                    String(input),
                    'https://titleknown.tumblr.com/post/801061841418780672',
                );
                return new Response(`
                    <meta property="og:title" content="TitleKnown">
                    <meta property="og:description" content="The shortened Tumblr summary...">
                    <meta name="parsely-tags" content="page:undefined, my art,kosa,kids online safety act,app store accountability act,censorship,internet censorship,creative commons,cc-by,internet freedom">
                    <div class="post-left post">
                        <div class="npf_row">
                            <a data-big-photo="https://64.media.tumblr.com/post/s1280x1920/poster.png">
                                <img src="https://64.media.tumblr.com/post/s500x750/poster.png">
                            </a>
                        </div>
                        <p>
                            The complete opening has a
                            <a href="https://example.com/detail">linked passage</a>.
                        </p>
                        <p>${bodyPadding}</p>
                        <p>Unsafe <a href="javascript:alert(1)">link label</a> remains text.</p>
                        <p>Final <i>paragraph</i> from the real post.</p>
                        <div class="info">377 notes</div>
                    </div>
                    <script type="application/ld+json">
                    {
                        "@type": "SocialMediaPosting",
                        "datePublished": "2025-11-24T02:41:43+00:00",
                        "author": {
                            "name": "titleknown",
                            "url": "https://titleknown.tumblr.com/",
                            "image": {"url": "https://64.media.tumblr.com/avatar.pnj"}
                        },
                        "image": "https://64.media.tumblr.com/post/s540x810/poster.png",
                        "articleBody": "The shortened Tumblr summary..."
                    }
                    </script>
                `, { headers: { 'Content-Type': 'text/html' } });
            };
            try {
                const response = await tumblrHandler.handle(
                    'https://www.tumblr.com/titleknown/801061841418780672',
                    env,
                );
                assert.equal(response.success, true);
                assert.equal(response.data?.authorName, 'TitleKnown');
                assert.equal(
                    response.data?.context,
                    '#my-art #kosa #kids-online-safety-act #app-store-accountability-act #censorship #internet-censorship #creative-commons #cc-by #internet-freedom',
                );
                assert.match(
                    response.data?.description || '',
                    /\[linked passage\]\(https:\/\/example\.com\/detail\)/,
                );
                assert.match(
                    response.data?.description || '',
                    /Final \*paragraph\* from the real post\./,
                );
                assert.doesNotMatch(
                    response.data?.description || '',
                    /shortened Tumblr summary|javascript:/,
                );
                assert.match(response.data?.description || '', /Unsafe link label remains text\./);
                assert.equal(
                    response.data?.image,
                    'https://64.media.tumblr.com/post/s1280x1920/poster.png',
                );
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'twitchHandler renders public clip GraphQL metadata with playable video',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input, init) => {
                assert.equal(String(input), 'https://gql.twitch.tv/gql');
                assert.equal(new Headers(init?.headers).get('Client-ID'), 'kimne78kx3ncx6brgo4mv6wki5h1ko');
                const request = JSON.parse(String(init?.body)) as {
                    query?: string;
                    variables?: { slug?: string };
                };
                assert.equal(request.variables?.slug, 'GoodGoodWaffleTwitchRaid');
                assert.match(request.query || '', /playbackAccessToken/);
                return Response.json({ data: { clip: {
                    slug: 'GoodGoodWaffleTwitchRaid',
                    title: 'We go crazy with the flick for the win :)',
                    createdAt: '2019-10-01T20:15:47Z',
                    durationSeconds: 30,
                    viewCount: 224,
                    thumbnailURL: 'https://static-cdn.jtvnw.net/clip.jpg',
                    broadcaster: {
                        displayName: 'TSoonami',
                        login: 'tsoonami',
                        profileImageURL: 'https://static-cdn.jtvnw.net/profile.png',
                    },
                    curator: { displayName: 'Clipper', login: 'clipper' },
                    game: { displayName: 'Apex Legends' },
                    playbackAccessToken: {
                        signature: 'clip-signature',
                        value: '{"authorization":{"forbidden":false}}',
                    },
                    videoQualities: [{
                        sourceURL: 'https://d1ndex63qxojbr.cloudfront.net/clip/index.mp4',
                        quality: '720',
                        frameRate: 60,
                    }],
                } } });
            };
            try {
                const response = await twitchHandler.handle(
                    'https://clips.twitch.tv/GoodGoodWaffleTwitchRaid',
                    env,
                );
                assert.equal(response.success, true);
                assert.equal(response.data?.authorName, 'TSoonami');
                assert.equal(response.data?.description, '');
                assert.equal(response.data?.context, 'Apex Legends · Clipped by Clipper · 30s');
                assert.equal(response.data?.stats, '👁️ 224 views');
                const mediaUrl = new URL(response.data?.video?.url || '');
                assert.equal(
                    mediaUrl.origin + mediaUrl.pathname,
                    'https://d1ndex63qxojbr.cloudfront.net/clip/index.mp4',
                );
                assert.equal(mediaUrl.searchParams.get('sig'), 'clip-signature');
                assert.equal(
                    mediaUrl.searchParams.get('token'),
                    '{"authorization":{"forbidden":false}}',
                );
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'deviantartHandler preserves public photo metadata stats and signed media',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input, init) => {
                const url = new URL(String(input));
                assert.equal(url.origin + url.pathname, 'https://backend.deviantart.com/oembed');
                assert.equal(
                    url.searchParams.get('url'),
                    'https://www.deviantart.com/team/art/Fella-Celebrates-100k-971957229',
                );
                assert.equal(init?.headers && new Headers(init.headers).get('User-Agent'), 'FixEmbed/1.0 (+https://fixembed.app)');
                return Response.json({
                    version: '1.0',
                    type: 'photo',
                    title: 'Fella Celebrates 100k',
                    description: 'A public milestone illustration.',
                    url: 'https://images-wixmp-ed30a86b8c4ca887773594c2.wixmp.com/fella.png?token=signed-value',
                    author_name: 'team',
                    author_url: 'https://www.deviantart.com/team',
                    provider_name: 'DeviantArt',
                    provider_url: 'https://www.deviantart.com',
                    safety: 'nonadult',
                    pubdate: '2023-08-08T12:34:56Z',
                    width: 774,
                    height: 1032,
                    thumbnail_url: 'https://images-wixmp-ed30a86b8c4ca887773594c2.wixmp.com/fella-thumb.jpg?token=thumb',
                    community: {
                        statistics: {
                            _attributes: {
                                views: '1234',
                                favorites: '56',
                                comments: '7',
                                downloads: '8',
                            },
                        },
                    },
                    copyright: {
                        _attributes: {
                            year: '2023',
                            owner: 'team',
                        },
                    },
                }, {
                    headers: {
                        'Content-Type': 'application/json',
                        'Content-Length': '1024',
                    },
                });
            };
            try {
                const response = await deviantartHandler.handle(
                    'https://www.deviantart.com/team/art/Fella-Celebrates-100k-971957229',
                    env,
                );
                assert.equal(response.success, true);
                assert.equal(response.source, 'first-party');
                assert.equal(response.data?.platform, 'deviantart');
                assert.equal(response.data?.title, 'Fella Celebrates 100k');
                assert.equal(response.data?.description, 'A public milestone illustration.');
                assert.equal(response.data?.authorName, 'team');
                assert.equal(response.data?.authorHandle, '@team');
                assert.equal(response.data?.authorUrl, 'https://www.deviantart.com/team');
                assert.equal(
                    response.data?.image,
                    'https://images-wixmp-ed30a86b8c4ca887773594c2.wixmp.com/fella.png?token=signed-value',
                );
                assert.equal(response.data?.timestamp, '2023-08-08T12:34:56.000Z');
                assert.equal(
                    response.data?.stats,
                    '👁️ 1.2K views  ❤️ 56 favorites  💬 7 comments  ⬇️ 8 downloads',
                );
                assert.equal(response.data?.context, '© 2023 team');
                assert.equal(response.data?.sensitive, false);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'deviantartHandler treats mature video as a spoiler preview and rejects unsafe identity URLs',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async () => Response.json({
                type: 'video',
                title: 'A public animation',
                url: 'https://attacker.example/not-a-safe-video.mp4',
                thumbnail_url: 'https://images-wixmp-ed30a86b8c4ca887773594c2.wixmp.com/preview.jpg?token=signed',
                author_name: 'artist',
                author_url: 'https://attacker.example/artist',
                provider_name: 'DeviantArt',
                safety: 'mature',
                pubdate: '2024-01-02T03:04:05Z',
            });
            try {
                const response = await deviantartHandler.handle(
                    'https://www.deviantart.com/artist/art/A-public-animation-123',
                    env,
                );
                assert.equal(response.success, true);
                assert.equal(response.data?.authorUrl, undefined);
                assert.equal(response.data?.authorHandle, '@artist');
                assert.equal(response.data?.video, undefined);
                assert.equal(
                    response.data?.image,
                    'https://images-wixmp-ed30a86b8c4ca887773594c2.wixmp.com/preview.jpg?token=signed',
                );
                assert.equal(response.data?.sensitive, true);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'deviantartHandler bounds rate limits and oversized metadata responses',
        run: async () => {
            const originalFetch = globalThis.fetch;
            try {
                globalThis.fetch = async () => new Response(null, { status: 429 });
                const throttled = await deviantartHandler.handle(
                    'https://sta.sh/01throttled',
                    env,
                );
                assert.equal(throttled.success, false);
                assert.match(throttled.error || '', /rate limited/i);
                assert.equal(throttled.redirect, 'https://sta.sh/01throttled');

                globalThis.fetch = async () => new Response('{}', {
                    headers: { 'Content-Length': '512001' },
                });
                const oversized = await deviantartHandler.handle(
                    'https://sta.sh/01oversized',
                    env,
                );
                assert.equal(oversized.success, false);
                assert.match(oversized.error || '', /response too large/i);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'deviantartHandler preserves signed GIF media and degrades missing optional fields',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const signedGif = 'https://images-wixmp-ed30a86b8c4ca887773594c2.wixmp.com/art.gif?token=signed-gif';
            globalThis.fetch = async () => Response.json({
                type: 'photo',
                title: 'Animated work',
                url: signedGif,
                author_name: 'artist',
                author_url: 'https://www.deviantart.com/artist',
                provider_name: 'DeviantArt',
                safety: 'nonadult',
            });
            try {
                const response = await deviantartHandler.handle(
                    'https://www.deviantart.com/artist/art/Animated-work-456',
                    env,
                );
                assert.equal(response.success, true);
                assert.equal(response.data?.image, signedGif);
                assert.equal(response.data?.stats, undefined);
                assert.equal(response.data?.timestamp, undefined);
                assert.equal(response.data?.context, undefined);
                assert.equal(response.data?.sensitive, false);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'deviantartHandler degrades unsafe photo media without fetching it',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async () => Response.json({
                type: 'photo',
                title: 'Text-only recovery',
                url: 'https://attacker.example/private.jpg',
                author_name: 'artist',
                author_url: 'https://www.deviantart.com/artist',
                provider_name: 'DeviantArt',
                safety: 'nonadult',
            });
            try {
                const response = await deviantartHandler.handle(
                    'https://www.deviantart.com/artist/art/Text-only-recovery-789',
                    env,
                );
                assert.equal(response.success, true);
                assert.equal(response.data?.image, undefined);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'deviantartHandler negatively caches not-found responses',
        run: async () => {
            const originalFetch = globalThis.fetch;
            let requests = 0;
            globalThis.fetch = async () => {
                requests += 1;
                return new Response(null, { status: 404 });
            };
            try {
                const url = 'https://sta.sh/01missing';
                const first = await deviantartHandler.handle(url, env);
                const second = await deviantartHandler.handle(url, env);
                assert.equal(first.success, false);
                assert.equal(second.success, false);
                assert.match(second.error || '', /returned 404/i);
                assert.equal(requests, 1);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'deviantartHandler coalesces concurrent misses and caches success',
        run: async () => {
            const originalFetch = globalThis.fetch;
            let requests = 0;
            globalThis.fetch = async () => {
                requests += 1;
                await Promise.resolve();
                return Response.json({
                    type: 'photo',
                    title: 'Coalesced work',
                    url: 'https://images-wixmp-ed30a86b8c4ca887773594c2.wixmp.com/coalesced.jpg?token=signed',
                    author_name: 'artist',
                    author_url: 'https://www.deviantart.com/artist',
                    provider_name: 'DeviantArt',
                    safety: 'nonadult',
                });
            };
            try {
                const url = 'https://www.deviantart.com/artist/art/Coalesced-work-987';
                const [first, second] = await Promise.all([
                    deviantartHandler.handle(url, env),
                    deviantartHandler.handle(url, env),
                ]);
                const third = await deviantartHandler.handle(url, env);
                assert.equal(first.success, true);
                assert.equal(second.success, true);
                assert.equal(third.success, true);
                assert.equal(requests, 1);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'pinterestHandler safely resolves short links and preserves full-size Pin metadata',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            globalThis.fetch = async (input, init) => {
                const url = String(input);
                requested.push(url);
                if (url === 'https://pin.it/CjGnCP20L') {
                    return new Response(null, {
                        status: 308,
                        headers: { Location: 'https://api.pinterest.com/url_shortener/CjGnCP20L/redirect/' },
                    });
                }
                if (url.includes('/url_shortener/')) {
                    return new Response(null, {
                        status: 302,
                        headers: { Location: 'https://www.pinterest.com/pin/424605071145119869/sent/?invite_code=test' },
                    });
                }
                if (url === 'https://www.pinterest.com/christinaebrautaset/') {
                    assert.equal(init?.redirect, 'manual');
                    return new Response(`<!doctype html><html><body><script>{
                        "owner":{"full_name":"christinabrautaset","username":"christinaebrautaset",
                        "image_medium_url":"https://i.pinimg.com/75x75_RS/ba/ab/af/avatar.jpg"}
                    }</script></body></html>`, { status: 200, headers: { 'Content-Type': 'text/html' } });
                }
                return new Response(`<!doctype html><html><head>
                    <meta property="og:title" content="Summer trip ideas">
                    <meta property="og:description" content="Mallorca with friends">
                    <meta property="og:image" content="https://i.pinimg.com/736x/example.jpg">
                    <meta property="og:image:width" content="736">
                    <meta property="og:image:height" content="981">
                    <meta property="og:updated_time" content="2026-05-27T21:03:02.000Z">
                    <script>{"nativeCreator":{"fullName":"christinabrautaset","username":"christinaebrautaset"}}</script>
                </head></html>`, { status: 200, headers: { 'Content-Type': 'text/html' } });
            };
            try {
                const response = await pinterestHandler.handle('https://pin.it/CjGnCP20L', env);
                assert.equal(requested.length, 4);
                assert.equal(response.success, true);
                assert.equal(response.source, 'first-party');
                assert.equal(response.data?.platform, 'pinterest');
                assert.equal(response.data?.title, 'Summer trip ideas');
                assert.equal(response.data?.description, 'Mallorca with friends');
                assert.equal(response.data?.image, 'https://i.pinimg.com/736x/example.jpg');
                assert.equal(response.data?.url, 'https://www.pinterest.com/pin/424605071145119869/');
                assert.equal(response.data?.timestamp, '2026-05-27T21:03:02.000Z');
                assert.equal(response.data?.authorName, 'christinabrautaset');
                assert.equal(response.data?.authorHandle, '@christinaebrautaset');
                assert.equal(response.data?.authorUrl, 'https://www.pinterest.com/christinaebrautaset/');
                assert.equal(
                    response.data?.authorAvatar,
                    'https://i.pinimg.com/originals/ba/ab/af/avatar.jpg',
                );
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'pinterestHandler rejects short-link redirects outside Pinterest',
        run: async () => {
            const originalFetch = globalThis.fetch;
            let requests = 0;
            globalThis.fetch = async () => {
                requests += 1;
                return new Response(null, {
                    status: 302,
                    headers: { Location: 'https://example.com/private-target' },
                });
            };
            try {
                const response = await pinterestHandler.handle('https://pin.it/unsafe', env);
                assert.equal(requests, 1);
                assert.equal(response.success, false);
                assert.match(response.error || '', /unsafe pinterest redirect/i);
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'pinterestHandler rejects oversized Pin pages before parsing them',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async () => new Response('<html></html>', {
                status: 200,
                headers: { 'Content-Length': '5000001' },
            });
            try {
                const response = await pinterestHandler.handle(
                    'https://www.pinterest.com/pin/424605071145119869/',
                    env,
                );
                assert.equal(response.success, false);
                assert.match(response.error || '', /response too large/i);
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'findHandler returns null for unsupported URLs',
        run: () => {
            assert.equal(findHandler('https://example.com/not-supported'), null);
            assert.equal(
                findHandler('https://www.deviantart.com/artist/art/work/comments/123'),
                null,
            );
        },
    },
    {
        name: 'pixivHandler uses Pixiv artwork data before Phixiv fallback',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            globalThis.fetch = async (input) => {
                requested.push(String(input));
                if (String(input).includes('/ajax/user/42')) {
                    return new Response(JSON.stringify({ error: false, body: {
                        image: 'https://i.pximg.net/user-profile/avatar_50.jpg',
                        imageBig: 'https://i.pximg.net/user-profile/avatar_170.jpg',
                    } }), { status: 200 });
                }
                if (String(input).endsWith('/pages')) {
                    return new Response(JSON.stringify({ error: false, body: [
                        { urls: { regular: 'https://i.pximg.net/page-1.jpg' } },
                        { urls: { regular: 'https://i.pximg.net/page-2.jpg' } },
                    ] }), { status: 200 });
                }
                return new Response(JSON.stringify({ error: false, body: {
                    title: 'Artwork', description: 'Uses &amp;#44; commas', userName: 'Artist', userId: '42',
                    userAccount: 'artist_account', bookmarkCount: 40, likeCount: 30,
                    viewCount: 500, commentCount: 2, createDate: '2026-07-13T19:00:00.000Z',
                    urls: { regular: 'https://i.pximg.net/img-original/artwork.jpg' },
                    userIllusts: {
                        '123': null,
                        '122': { profileImageUrl: 'https://i.pximg.net/user-profile/avatar.jpg' },
                    },
                } }), { status: 200 });
            };
            try {
                const response = await pixivHandler.handle('https://www.pixiv.net/artworks/123', env);
                assert.equal(requested.length, 3);
                assert.match(requested[0], /^https:\/\/www\.pixiv\.net\/ajax\/illust\/123/);
                assert.match(requested[1], /^https:\/\/www\.pixiv\.net\/ajax\/illust\/123\/pages/);
                assert.match(requested[2], /^https:\/\/www\.pixiv\.net\/ajax\/user\/42\?full=1/);
                assert.equal(response.source, 'first-party');
                assert.equal(response.data?.title, 'Artwork');
                assert.equal(response.data?.description, 'Uses , commas');
                assert.equal(response.data?.authorHandle, '@artist_account');
                assert.equal(response.data?.authorUrl, 'https://www.pixiv.net/en/users/42');
                assert.equal(
                    response.data?.authorAvatar,
                    'https://fixembed.app/proxy/pixiv?url=https%3A%2F%2Fi.pximg.net%2Fuser-profile%2Favatar_170.jpg',
                );
                assert.deepEqual(response.data?.images, [
                    'https://fixembed.app/proxy/pixiv?url=https%3A%2F%2Fi.pximg.net%2Fpage-1.jpg',
                    'https://fixembed.app/proxy/pixiv?url=https%3A%2F%2Fi.pximg.net%2Fpage-2.jpg',
                ]);
                assert.equal(response.data?.stats, '💬 2 ❤️ 30 👁️ 500 🔖 40');
                assert.equal(response.data?.timestamp, '2026-07-13T19:00:00.000Z');
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'pixivHandler recovers blocked artwork metadata from official Pixiv oEmbed',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            globalThis.fetch = async (input) => {
                const url = String(input);
                requested.push(url);
                if (url.includes('/ajax/illust/789')) {
                    return new Response('blocked', { status: 403 });
                }
                if (url.startsWith('https://embed.pixiv.net/oembed.php?')) {
                    return Response.json({
                        version: '1.0',
                        type: 'rich',
                        title: 'Official artwork',
                        author_name: 'Official artist',
                        author_url: 'https://www.pixiv.net/en/users/42',
                        thumbnail_url: 'https://embed.pixiv.net/decorate.php?illust_id=789&mdate=1783900800',
                        width: 600,
                        height: 315,
                    });
                }
                throw new Error(`Unexpected request: ${url}`);
            };
            try {
                const response = await pixivHandler.handle('https://www.pixiv.net/artworks/789', env);
                assert.equal(requested.length, 2);
                assert.match(requested[1], /^https:\/\/embed\.pixiv\.net\/oembed\.php\?/);
                assert.equal(response.success, true);
                assert.equal(response.source, 'first-party');
                assert.equal(response.data?.title, 'Official artwork');
                assert.equal(response.data?.authorName, 'Official artist');
                assert.equal(response.data?.authorUrl, 'https://www.pixiv.net/en/users/42');
                assert.equal(response.data?.timestamp, '2026-07-13T00:00:00.000Z');
                assert.equal(
                    response.data?.image,
                    'https://fixembed.app/proxy/pixiv?url=https%3A%2F%2Fembed.pixiv.net%2Fdecorate.php%3Fillust_id%3D789%26mdate%3D1783900800',
                );
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'bilibiliHandler uses Bilibili API data before VxBilibili fallback',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            globalThis.fetch = async (input) => {
                requested.push(String(input));
                return new Response(JSON.stringify({ code: 0, data: {
                    title: 'Video', desc: 'Description', pic: '//i0.hdslb.com/video.jpg',
                    owner: { name: 'Creator', mid: 42, face: 'https://i0.hdslb.com/avatar.jpg' },
                    stat: { view: 98765, reply: 321, coin: 456, favorite: 1000, share: 42, like: 5000 },
                    pubdate: 1783987200,
                } }), { status: 200 });
            };
            try {
                const response = await bilibiliHandler.handle('https://www.bilibili.com/video/BV1xx411c7mD', env);
                assert.equal(requested.length, 1);
                assert.match(requested[0], /^https:\/\/api\.bilibili\.com\/x\/web-interface\/view/);
                assert.equal(response.source, 'first-party');
                assert.equal(response.data?.title, 'Video');
                assert.equal(response.data?.authorAvatar, 'https://i0.hdslb.com/avatar.jpg');
                assert.equal(response.data?.stats, '💬 321 ❤️ 5K 👁️ 98.8K 🪙 456 🔖 1K 🔁 42');
                assert.equal(response.data?.timestamp, new Date(1783987200 * 1000).toISOString());
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'youtubeHandler uses official YouTube oEmbed before external fallbacks',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            globalThis.fetch = async (input) => {
                requested.push(String(input));
                return new Response(JSON.stringify({
                    title: 'Official video', author_name: 'Creator',
                    author_url: 'https://www.youtube.com/@creator',
                    thumbnail_url: 'https://i.ytimg.com/vi/abc123/hqdefault.jpg',
                }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            };
            try {
                const response = await youtubeHandler.handle('https://youtu.be/abc123', env);
                assert.equal(requested.length, 1);
                assert.match(requested[0], /^https:\/\/www\.youtube\.com\/oembed/);
                assert.equal(response.source, 'first-party');
                assert.equal(response.data?.title, 'Official video');
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'YouTube community posts render creator text stats and full-size media',
        run: () => {
            const html = `<meta itemprop="datePublished" content="2026-07-13T19:00:00Z"><script>const preloadNames = ["backstagePostRenderer"];</script><script>var ytInitialData = {
                "contents": {"backstagePostRenderer": {
                    "postId": "UgkxExample123",
                    "authorText": {"runs": [{"text": "Creator Name"}]},
                    "authorEndpoint": {"browseEndpoint": {"canonicalBaseUrl": "/@creator"}},
                    "authorThumbnail": {"thumbnails": [{"url": "//yt3.example/avatar.jpg", "width": 88}]},
                    "contentText": {"runs": [{"text": "A detailed community update with an image."}]},
                    "voteCount": {"simpleText": "1.2K"},
                    "replyCount": {"runs": [{"text": "34"}]},
                    "backstageAttachment": {"backstageImageRenderer": {"image": {"thumbnails": [
                        {"url": "https://yt3.example/small.jpg", "width": 320, "height": 180},
                        {"url": "https://yt3.example/full.jpg", "width": 1280, "height": 720}
                    ]}}}
                }}
            };</script>`;

            const data = parseYouTubeCommunityPostHtml(
                html,
                'https://www.youtube.com/post/UgkxExample123',
            );

            assert.equal(data?.authorName, 'Creator Name');
            assert.equal(data?.description, 'A detailed community update with an image.');
            assert.equal(data?.image, 'https://yt3.example/full.jpg');
            assert.equal(data?.stats, '👍 1.2K  💬 34');
            assert.equal(data?.authorUrl, 'https://www.youtube.com/@creator');
            assert.equal(data?.authorAvatar, 'https://yt3.example/avatar.jpg');
            assert.equal(data?.timestamp, '2026-07-13T19:00:00.000Z');
            assert.equal(data?.siteName, 'FixEmbed • ▶️ YouTube');
        },
    },
    {
        name: 'youtubeHandler fetches community posts directly from YouTube',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            globalThis.fetch = async (input) => {
                requested.push(String(input));
                return new Response(
                    '<meta property="og:description" content="Official community update"><meta property="og:image" content="https://yt3.example/post.jpg"><meta itemprop="author" content="Creator">',
                    { status: 200 },
                );
            };
            try {
                const response = await youtubeHandler.handle(
                    'https://www.youtube.com/post/UgkxExample123',
                    env,
                );
                assert.equal(requested.length, 1);
                assert.equal(requested[0], 'https://www.youtube.com/post/UgkxExample123');
                assert.equal(response.success, true);
                assert.equal(response.source, 'first-party');
                assert.equal(response.data?.image, 'https://yt3.example/post.jpg');
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'youtubeHandler retries the official mobile page when desktop metadata is unavailable',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            globalThis.fetch = async (input) => {
                const url = String(input);
                requested.push(url);
                if (url.startsWith('https://www.youtube.com/')) {
                    return new Response('<html>No post metadata</html>', { status: 200 });
                }
                return new Response(
                    '<meta property="og:description" content="Mobile community update"><meta property="og:image" content="https://yt3.example/mobile-post.jpg">',
                    { status: 200 },
                );
            };
            try {
                const response = await youtubeHandler.handle(
                    'https://www.youtube.com/post/UgkxExample123',
                    env,
                );
                assert.deepEqual(requested, [
                    'https://www.youtube.com/post/UgkxExample123',
                    'https://m.youtube.com/post/UgkxExample123',
                ]);
                assert.equal(response.success, true);
                assert.equal(response.data?.image, 'https://yt3.example/mobile-post.jpg');
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'youtubeHandler uses public metadata included with a YouTube access-denied response',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async () => new Response(
                '<meta property="og:description" content="Public post text"><meta property="og:image" content="https://yt3.example/public-post.jpg">',
                { status: 403 },
            );
            try {
                const response = await youtubeHandler.handle(
                    'https://www.youtube.com/post/UgkxExample123',
                    env,
                );
                assert.equal(response.success, true);
                assert.equal(response.source, 'first-party');
                assert.equal(response.data?.image, 'https://yt3.example/public-post.jpg');
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'instagramHandler uses Instagram embed data before external fallbacks',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            globalThis.fetch = async (input) => {
                requested.push(String(input));
                return new Response('<html><script>{"username":"creator","taken_at":1783969200,"display_url":"https:\\/\\/scontent.example.com\\/photo.jpg?x=1&amp;amp;y=2","text":"Caption","edge_media_preview_like":{"count":1284},"edge_media_to_parent_comment":{"count":37}}</script></html>', { status: 200 });
            };
            try {
                const response = await instagramHandler.handle('https://www.instagram.com/p/ABC123/', env);
                assert.equal(requested.length, 1);
                assert.match(requested[0], /^https:\/\/www\.instagram\.com\/p\/ABC123\/embed\/captioned\//);
                assert.equal(response.source, 'first-party');
                assert.equal(response.data?.image, 'https://scontent.example.com/photo.jpg?x=1&y=2');
                assert.equal(response.data?.title, 'Caption');
                assert.equal(response.data?.description, '');
                assert.match(response.data?.stats || '', /1\.3K/);
                assert.match(response.data?.stats || '', /37/);
                assert.equal(response.data?.timestamp, '2026-07-13T19:00:00.000Z');
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'instagramHandler preserves every distinct image in a carousel',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const imageUrls = Array.from(
                { length: 9 },
                (_, index) => `https://scontent.example.com/carousel-${index + 1}.jpg`,
            );
            globalThis.fetch = async () => new Response([
                '<span class="UsernameText">creator</span>',
                '<div class="Caption">creator<br /><br />Carousel caption</div>',
                '<script>',
                JSON.stringify({
                    edge_sidecar_to_children: {
                        edges: [
                            { node: { display_url: imageUrls[0] } },
                            ...imageUrls.map((display_url) => ({ node: { display_url } })),
                            { node: { display_url: 'http://untrusted.example/carousel.jpg' } },
                        ],
                    },
                }),
                '</script>',
            ].join(''), { status: 200 });
            try {
                const response = await instagramHandler.handle(
                    'https://www.instagram.com/p/NineImages/',
                    env,
                );

                assert.equal(response.success, true);
                assert.equal(response.source, 'first-party');
                assert.deepEqual(response.data?.images, imageUrls);
                assert.equal(response.data?.image, imageUrls[0]);
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'instagramHandler preserves carousel images from escaped Instagram contextJSON',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const imageUrls = Array.from(
                { length: 10 },
                (_, index) => `https://scontent.example.com/escaped-carousel-${index + 1}.jpg?token=abc%3D%3D&index=${index + 1}`,
            );
            const contextJson = JSON.stringify({
                context: { type: 'GraphSidecar', shortcode: 'Da5rB1BFp7l' },
                gql_data: {
                    shortcode_media: {
                        __typename: 'GraphSidecar',
                        display_url: imageUrls[0],
                        edge_liked_by: { count: 9 },
                        edge_media_to_comment: { count: 4 },
                        edge_sidecar_to_children: {
                            edges: imageUrls.map((display_url) => ({ node: { display_url } })),
                        },
                    },
                },
            })
                .replace(/%/g, '\\u0025')
                .replace(/&/g, '\\u0026')
                .replace(/\//g, '\\/');
            globalThis.fetch = async () => new Response(
                `<script>${JSON.stringify({ contextJSON: contextJson })}</script>`,
                { status: 200 },
            );
            try {
                const response = await instagramHandler.handle(
                    'https://www.instagram.com/p/Da5rB1BFp7l/',
                    env,
                );

                assert.equal(response.success, true);
                assert.equal(response.source, 'first-party');
                assert.deepEqual(response.data?.images, imageUrls);
                assert.equal(response.data?.image, imageUrls[0]);
                assert.match(response.data?.stats || '', /9/);
                assert.match(response.data?.stats || '', /4/);
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'instagramHandler restores public likes and comments when anonymous embed data omits them',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            globalThis.fetch = async (input) => {
                const url = String(input);
                requested.push(url);
                if (url.includes('/p/StatsPost/embed/captioned/')) {
                    return new Response([
                        '<span class="UsernameText">creator</span>',
                        '<div class="Caption">creator<br /><br />Stats caption</div>',
                        '<script>{"contextJSON":"{}","display_url":"https:\\/\\/scontent.example.com\\/stats.jpg"}</script>',
                    ].join(''), { status: 200 });
                }
                if (url === 'https://r.jina.ai/https://www.instagram.com/p/StatsPost/') {
                    return new Response([
                        '## View all 17 comments',
                        '',
                        '2,345',
                        '',
                        '[20 hours ago](https://www.instagram.com/creator/p/StatsPost/)',
                    ].join('\n'), { status: 200 });
                }
                throw new Error(`Unexpected request: ${url}`);
            };
            try {
                const response = await instagramHandler.handle(
                    'https://www.instagram.com/p/StatsPost/',
                    env,
                );

                assert.equal(response.success, true);
                assert.equal(response.source, 'first-party');
                assert.deepEqual(requested, [
                    'https://www.instagram.com/p/StatsPost/embed/captioned/',
                    'https://r.jina.ai/https://www.instagram.com/p/StatsPost/',
                ]);
                assert.match(response.data?.stats || '', /2\.3K/);
                assert.match(response.data?.stats || '', /17/);
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'instagramHandler keeps media when Instagram embed metadata has no media URL',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.includes('instagram.com/p/DadSNf5EdUy/embed/captioned')) {
                    return new Response('<div class="Caption">A post caption</div>', { status: 200 });
                }
                if (url.includes('vxinstagram.com')) {
                    return new Response('', { status: 404 });
                }
                if (url.includes('kkinstagram.com')) {
                    return new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
                        status: 200,
                        headers: { 'Content-Type': 'image/jpeg' },
                    });
                }
                throw new Error(`Unexpected request: ${url}`);
            };
            try {
                const response = await instagramHandler.handle('https://www.instagram.com/p/DadSNf5EdUy/', env);
                assert.equal(response.success, true);
                assert.equal(response.source, 'fallback');
                assert.equal(response.data?.image, 'https://kkinstagram.com/p/DadSNf5EdUy/');
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'instagramHandler uses a kkinstagram CDN redirect without fetching the CDN',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            globalThis.fetch = async (input, init) => {
                const url = String(input);
                requested.push(url);
                if (url.includes('instagram.com/p/KkRedirectPost/embed/captioned')) {
                    return new Response('<div class="Caption">A post caption</div>', { status: 200 });
                }
                if (url.includes('www.instagram.com/p/KkRedirectPost/')) {
                    return new Response('', { status: 429 });
                }
                if (url.includes('vxinstagram.com')) {
                    return new Response('', { status: 404 });
                }
                if (url.includes('kkinstagram.com/p/KkRedirectPost')) {
                    assert.equal(init?.redirect, 'manual');
                    return new Response(null, {
                        status: 302,
                        headers: { Location: 'https://scontent-iad3-1.cdninstagram.com/v/t51.82787-15/photo.jpg?x=1' },
                    });
                }
                throw new Error(`Unexpected request: ${url}`);
            };
            try {
                const response = await instagramHandler.handle('https://www.instagram.com/p/KkRedirectPost/', env);
                assert.equal(response.success, true);
                assert.equal(response.data?.image, 'https://kkinstagram.com/p/KkRedirectPost/');
                assert.equal(requested.some((url) => url.includes('cdninstagram.com')), false);
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'instagramHandler ignores kkinstagram redirects that leave Instagram CDN',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.includes('instagram.com/p/KkBadRedirect/embed/captioned')) {
                    return new Response('<div class="Caption">A post caption</div>', { status: 200 });
                }
                if (url.includes('kkinstagram.com/p/KkBadRedirect')) {
                    return new Response(null, { status: 302, headers: { Location: 'https://www.instagram.com/accounts/login/' } });
                }
                return new Response('', { status: 404 });
            };
            try {
                const response = await instagramHandler.handle('https://www.instagram.com/p/KkBadRedirect/', env);
                assert.notEqual(response.data?.image, 'https://kkinstagram.com/p/KkBadRedirect/');
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'instagramHandler resolves share URLs through Instagram before rendering',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            globalThis.fetch = async (input) => {
                const url = String(input);
                requested.push(url);
                if (url.includes('/share/p/')) {
                    const response = new Response('', { status: 200 });
                    Object.defineProperty(response, 'url', {
                        value: 'https://www.instagram.com/p/DadSNf5EdUy/',
                    });
                    return response;
                }
                if (url.includes('/p/DadSNf5EdUy/embed/captioned/')) {
                    return new Response(
                        '<script>{"username":"creator","display_url":"https:\\/\\/scontent.example.com\\/photo.jpg","text":"Resolved post"}</script>',
                        { status: 200 },
                    );
                }
                throw new Error(`Unexpected request: ${url}`);
            };
            try {
                const response = await instagramHandler.handle(
                    'https://www.instagram.com/share/p/BAAAAExample/',
                    env,
                );
                assert.equal(response.success, true);
                assert.equal(response.source, 'first-party');
                assert.equal(response.data?.url, 'https://www.instagram.com/p/DadSNf5EdUy/');
                assert.equal(response.data?.timestamp, '2026-07-06T16:08:03.275Z');
                assert.equal(requested.length, 2);
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'instagramHandler rejects share URLs on lookalike hosts without fetching them',
        run: async () => {
            const originalFetch = globalThis.fetch;
            let fetched = false;
            globalThis.fetch = async () => {
                fetched = true;
                return new Response('', { status: 200 });
            };
            try {
                const response = await instagramHandler.handle(
                    'https://attacker.example/instagram.com/share/p/BAAAAExample/',
                    env,
                );
                assert.equal(response.success, false);
                assert.equal(fetched, false);
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'instagramHandler exposes reel video from the VxInstagram recovery response',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.includes('instagram.com/p/DaneAqzR3eV/embed/captioned')) {
                    return new Response('<div class="Caption">A reel caption</div><script>{"display_url":"https:\\/\\/scontent.example.com\\/poster.jpg"}</script>', { status: 200 });
                }
                if (url === 'https://www.instagram.com/reel/DaneAqzR3eV/') {
                    return new Response('', { status: 429 });
                }
                if (url.includes('vxinstagram.com/reel/DaneAqzR3eV')) {
                    return new Response('<meta property="og:video" content="https://vxinstagram.com/offload/DaneAqzR3eV/0.mp4">', { status: 200 });
                }
                throw new Error(`Unexpected request: ${url}`);
            };
            try {
                const response = await instagramHandler.handle('https://www.instagram.com/reel/DaneAqzR3eV/', env);
                assert.equal(response.success, true);
                assert.equal(response.source, 'fallback');
                assert.match(response.data?.video?.url || '', /^https:\/\/fixembed\.app\/video\/instagram\?url=/);
                assert.equal(response.data?.video?.thumbnail, 'https://scontent.example.com/poster.jpg');
                assert.equal(response.data?.image, 'https://scontent.example.com/poster.jpg');
                assert.equal(response.data?.timestamp, '2026-07-10T15:03:33.951Z');
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'instagramHandler prefers Snapsave reel media over an unverified Vx offload',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            const sourceUrl = 'https://www.instagram.com/reel/DcwEt4Av7ju/';
            const videoHtml = [
                '<a href=\"https://d.rapidcdn.app/v2?token=video-token\">',
                'Download Video',
                '</a>',
            ].join('');
            const decodedVideoResponse = [
                'document.getElementById(\"download-section\").innerHTML = \"',
                videoHtml,
                '\"; document.getElementById(\"inputData\").remove();',
            ].join('');
            const encodedVideoResponse = Array.from(decodedVideoResponse)
                .map((character) => String(character.charCodeAt(0)))
                .join('a');
            const snapSaveVideoResponse = [
                'decodeURIComponent(escape(r))}(\"',
                encodedVideoResponse,
                '\",\"unused\",\"0123456789a\",\"0\",\"10\",\"unused\"))',
            ].join('');

            globalThis.fetch = async (input) => {
                const url = String(input);
                requested.push(url);
                if (url.includes('/p/DcwEt4Av7ju/embed/captioned/')) {
                    return new Response([
                        '<span class=\"UsernameText\">driixiii</span>',
                        '<div class=\"Caption\">by Sun</div>',
                        '<script>{\"display_url\":\"https:\\\/\\\/scontent.example.cdninstagram.com\\\/poster.jpg\"}</script>',
                    ].join(''), { status: 200 });
                }
                if (url === sourceUrl) {
                    return new Response('', { status: 429 });
                }
                if (url.includes('vxinstagram.com/reel/DcwEt4Av7ju')) {
                    return new Response(
                        '<meta property=\"og:video\" content=\"https://vxinstagram.com/offload/DcwEt4Av7ju/0.mp4\">',
                        { status: 200 },
                    );
                }
                if (url.includes('kkinstagram.com/reel/DcwEt4Av7ju')) {
                    return new Response('', { status: 404 });
                }
                if (url.includes('snapsave.app/action.php')) {
                    return new Response(snapSaveVideoResponse, { status: 200 });
                }
                throw new Error(`Unexpected request: ${url}`);
            };

            try {
                const response = await instagramHandler.handle(sourceUrl, env);
                const relayUrl = new URL(response.data?.video?.url || 'https://invalid.local/');
                const upstreamUrl = new URL(
                    relayUrl.searchParams.get('url') || 'https://invalid.local/',
                );

                assert.equal(response.success, true);
                assert.equal(response.source, 'fallback');
                assert.equal(relayUrl.pathname, '/video/instagram');
                assert.equal(upstreamUrl.hostname, 'd.rapidcdn.app');
                assert.equal(upstreamUrl.pathname, '/v2');
                assert.equal(
                    requested.some((request) => request.includes('snapsave.app/action.php')),
                    true,
                );
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'instagramHandler starts Snapsave reel recovery before canonical recovery settles',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const sourceUrl = 'https://www.instagram.com/reel/ConcurrentSnapsave/';
            let canonicalRequested = false;
            let snapsaveRequested = false;
            let releaseCanonical: (() => void) | undefined;
            const canonicalGate = new Promise<Response>((resolve) => {
                releaseCanonical = () => resolve(new Response('', { status: 429 }));
            });
            const videoHtml = [
                '<a href=\"https://d.rapidcdn.app/v2?token=concurrent-video\">',
                'Download Video',
                '</a>',
            ].join('');
            const decodedVideoResponse = [
                'document.getElementById(\"download-section\").innerHTML = \"',
                videoHtml,
                '\"; document.getElementById(\"inputData\").remove();',
            ].join('');
            const encodedVideoResponse = Array.from(decodedVideoResponse)
                .map((character) => String(character.charCodeAt(0)))
                .join('a');
            const snapSaveVideoResponse = [
                'decodeURIComponent(escape(r))}(\"',
                encodedVideoResponse,
                '\",\"unused\",\"0123456789a\",\"0\",\"10\",\"unused\"))',
            ].join('');

            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.includes('/p/ConcurrentSnapsave/embed/captioned/')) {
                    return new Response(
                        '<script>{\"display_url\":\"https:\\\/\\\/scontent.example.cdninstagram.com\\\/poster.jpg\"}</script>',
                        { status: 200 },
                    );
                }
                if (url === sourceUrl) {
                    canonicalRequested = true;
                    return canonicalGate;
                }
                if (url.includes('vxinstagram.com/reel/ConcurrentSnapsave')) {
                    return new Response(
                        '<meta property=\"og:video\" content=\"https://vxinstagram.com/offload/ConcurrentSnapsave/0.mp4\">',
                        { status: 200 },
                    );
                }
                if (url.includes('snapsave.app/action.php')) {
                    snapsaveRequested = true;
                    return new Response(snapSaveVideoResponse, { status: 200 });
                }
                if (url.includes('kkinstagram.com/reel/ConcurrentSnapsave')) {
                    return new Response('', { status: 404 });
                }
                throw new Error(`Unexpected request: ${url}`);
            };

            try {
                const responsePromise = instagramHandler.handle(sourceUrl, env);
                while (!canonicalRequested) {
                    await new Promise((resolve) => setTimeout(resolve, 0));
                }
                await Promise.resolve();
                const startedBeforeCanonicalSettled = snapsaveRequested;
                releaseCanonical?.();
                const response = await responsePromise;

                assert.equal(startedBeforeCanonicalSettled, true);
                assert.equal(response.success, true);
                const relayUrl = new URL(response.data?.video?.url || 'https://invalid.local/');
                const upstreamUrl = new URL(
                    relayUrl.searchParams.get('url') || 'https://invalid.local/',
                );
                assert.equal(upstreamUrl.hostname, 'd.rapidcdn.app');
            } finally {
                releaseCanonical?.();
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'instagramHandler enriches a skeletal reel from canonical Instagram metadata',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            const caption = [
                'You wouldn\u2019t download a car. Stop pirating 2026.',
                '',
                '#ai #bigtech #engineer #csmajor #linux',
            ].join('\n');
            globalThis.fetch = async (input) => {
                const url = String(input);
                requested.push(url);
                if (url.includes('instagram.com/p/Da6v0VOOeJL/embed/captioned')) {
                    return new Response('<html></html>', { status: 200 });
                }
                if (url === 'https://www.instagram.com/reel/Da6v0VOOeJL/') {
                    return new Response([
                        '<meta name="twitter:title" content="Aks (&#064;andysharma.418) &#x2022; Instagram reel" />',
                        '<meta property="og:image" content="https://scontent.example.cdninstagram.com/poster.jpg?x=1&amp;y=2" />',
                        '<meta property="og:url" content="https://www.instagram.com/andysharma.418/reel/Da6v0VOOeJL/" />',
                        '<script>',
                        JSON.stringify({
                            timeline: [{
                                code: 'Da6v0VOOeJL',
                                like_count: 1,
                                comment_count: 2,
                                caption: { text: 'Caption from another reel' },
                                taken_at: 1700000000,
                            }],
                            code: 'Da6v0VOOeJL',
                            user: {
                                username: 'andysharma.418',
                                profile_pic_url: 'https://scontent.example.cdninstagram.com/avatar.jpg?x=1&y=2',
                            },
                            like_count: 91462,
                            comment_count: 796,
                            caption: { text: caption },
                            taken_at: 1784323484,
                        }),
                        '</script>',
                    ].join(''), { status: 200 });
                }
                if (url.includes('vxinstagram.com/reel/Da6v0VOOeJL')) {
                    return new Response(
                        '<meta property="og:video" content="https://vxinstagram.com/offload/Da6v0VOOeJL/0.mp4">',
                        { status: 200 },
                    );
                }
                if (url.includes('kkinstagram.com/reel/Da6v0VOOeJL')) {
                    return new Response('', { status: 404 });
                }
                if (url.includes('snapsave.app/action.php')) {
                    return new Response('', { status: 503 });
                }
                throw new Error(`Unexpected request: ${url}`);
            };

            try {
                const response = await instagramHandler.handle(
                    'https://www.instagram.com/reel/Da6v0VOOeJL/',
                    env,
                );

                assert.equal(response.success, true);
                assert.equal(response.source, 'fallback');
                assert.equal(response.data?.authorName, 'Aks');
                assert.equal(response.data?.authorHandle, '@andysharma.418');
                assert.equal(
                    response.data?.authorUrl,
                    'https://www.instagram.com/andysharma.418/',
                );
                assert.equal(
                    response.data?.authorAvatar,
                    'https://scontent.example.cdninstagram.com/avatar.jpg?x=1&y=2',
                );
                assert.equal(response.data?.caption, caption);
                assert.match(response.data?.stats || '', /91\.5K/);
                assert.match(response.data?.stats || '', /796/);
                assert.equal(
                    response.data?.video?.thumbnail,
                    'https://scontent.example.cdninstagram.com/poster.jpg?x=1&y=2',
                );
                assert.equal(response.data?.timestamp, '2026-07-17T21:24:44.000Z');
                assert.deepEqual(requested, [
                    'https://www.instagram.com/p/Da6v0VOOeJL/embed/captioned/',
                    'https://kkinstagram.com/reel/Da6v0VOOeJL/',
                    'https://snapsave.app/action.php?lang=en',
                    'https://www.instagram.com/reel/Da6v0VOOeJL/',
                    'https://vxinstagram.com/reel/Da6v0VOOeJL/',
                ]);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'instagramHandler keeps the native reel poster with a fallback video',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            const fullCaption = 'Actual reel caption @cota_official with the complete event details, context, and creator notes that must survive beyond the compact title. #f1 #formula1 #motorsports #usgp';
            globalThis.fetch = async (input) => {
                const url = String(input);
                requested.push(url);
                if (url.includes('instagram.com/p/PreviewReel/embed/captioned')) {
                    return new Response([
                        '<a class="Avatar"><img src="https://scontent.example/avatar.jpg?x=1&amp;y=2" alt="creator" /></a>',
                        '<span class="UsernameText">creator</span>',
                        `<div class="Caption">creator<br /><br />${fullCaption}View all 133 comments</div>`,
                        '<script>',
                        'window.__data={"username":"creator","video_url":"https://scontent.example.cdninstagram.com/reel.mp4",',
                        '"thumbnail_src":"https://scontent.example/reel.jpg","comment_count":12};',
                        '</script>',
                    ].join(''), { status: 200 });
                }
                if (url.includes('vxinstagram.com/reel/PreviewReel')) {
                    return new Response(
                        '<meta property="og:video" content="https://vxinstagram.com/offload/PreviewReel/0.mp4">',
                        { status: 200 },
                    );
                }
                return new Response('', { status: 404 });
            };

            try {
                const response = await instagramHandler.handle(
                    'https://www.instagram.com/reel/PreviewReel/',
                    env,
                );
                assert.equal(response.success, true);
                assert.equal(response.source, 'fallback');
                assert.equal(
                    response.data?.video?.url,
                    'https://fixembed.app/video/instagram?url=https%3A%2F%2Fvxinstagram.com%2Foffload%2FPreviewReel%2F0.mp4',
                );
                assert.equal(response.data?.video?.thumbnail, 'https://scontent.example/reel.jpg');
                assert.equal(response.data?.image, 'https://scontent.example/reel.jpg');
                assert.equal(response.data?.authorName, 'creator');
                assert.equal(response.data?.authorHandle, '@creator');
                assert.equal(response.data?.authorUrl, 'https://www.instagram.com/creator/');
                assert.equal(response.data?.authorAvatar, 'https://scontent.example/avatar.jpg?x=1&y=2');
                assert.notEqual(response.data?.title, fullCaption);
                assert.match(response.data?.title || '', /\.\.\.$/);
                assert.equal(response.data?.caption, fullCaption);
                assert.doesNotMatch(response.data?.title || '', /^creator\b/i);
                assert.equal(
                    requested.includes('https://scontent.example.cdninstagram.com/reel.mp4'),
                    false,
                );
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'instagramHandler never downgrades a reel to a poster-only success',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            const sourceUrl = 'https://www.instagram.com/reel/Da-viZXsdih/';
            globalThis.fetch = async (input) => {
                const url = String(input);
                requested.push(url);
                if (url.includes('/p/Da-viZXsdih/embed/captioned/')) {
                    return new Response([
                        '<span class="UsernameText">_mohan_choudhary_</span>',
                        '<script>{"display_url":"https:\\/\\/scontent.example.cdninstagram.com\\/poster.jpg"}</script>',
                    ].join(''), { status: 200 });
                }
                if (url === sourceUrl) {
                    return new Response([
                        '<meta name="twitter:title" content="_mohan_choudhary_ (@_mohan_choudhary_) &#x2022; Instagram reel" />',
                        '<meta property="og:image" content="https://scontent.example.cdninstagram.com/poster.jpg" />',
                        '<script>{"code":"Da-viZXsdih","contentUrl":"https:\\/\\/scontent.example.cdninstagram.com\\/reel.mp4?x=1\\u0026y=2"}</script>',
                    ].join(''), { status: 200 });
                }
                if (url.includes('vxinstagram.com/reel/Da-viZXsdih')) {
                    return new Response(
                        '<meta property="og:video" content="https://vxinstagram.com/offload/Da-viZXsdih/0.mp4">',
                        { status: 200 },
                    );
                }
                if (url.includes('kkinstagram.com/reel/Da-viZXsdih')) {
                    return new Response('', { status: 404 });
                }
                if (url.includes('snapsave.app')) {
                    return new Response('', { status: 503 });
                }
                throw new Error(`Unexpected request: ${url}`);
            };

            try {
                const response = await instagramHandler.handle(sourceUrl, env);

                assert.equal(response.success, true);
                assert.equal(response.source, 'fallback');
                assert.equal(response.data?.image, 'https://scontent.example.cdninstagram.com/poster.jpg');
                assert.equal(
                    response.data?.video?.url,
                    'https://fixembed.app/video/instagram?url=https%3A%2F%2Fvxinstagram.com%2Foffload%2FDa-viZXsdih%2F0.mp4',
                );
                assert.equal(
                    requested.includes('https://scontent.example.cdninstagram.com/reel.mp4?x=1&y=2'),
                    false,
                );
                assert.equal(
                    requested.some((request) => request.includes('snapsave.app')),
                    true,
                );
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'instagramHandler rejects a Vx poster as recovered reel media',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            const sourceUrl = 'https://www.instagram.com/reel/PosterOnlyReel/';
            const photoHtml = '<a href="https://d.rapidcdn.app/d?token=photo">Download Photo</a>';
            const decodedPhotoResponse = [
                'document.getElementById("download-section").innerHTML = "',
                photoHtml,
                '"; document.getElementById("inputData").remove();',
            ].join('');
            const encodedPhotoResponse = Array.from(decodedPhotoResponse)
                .map((character) => String(character.charCodeAt(0)))
                .join('a');
            const snapSavePhotoResponse = [
                'decodeURIComponent(escape(r))}("',
                encodedPhotoResponse,
                '","unused","0123456789a","0","10","unused"))',
            ].join('');
            globalThis.fetch = async (input) => {
                const url = String(input);
                requested.push(url);
                if (url.includes('/p/PosterOnlyReel/embed/captioned/')) {
                    return new Response([
                        '<span class="UsernameText">creator</span>',
                        '<script>{"video_url":"https:\\/\\/internal.example\\/private.mp4","display_url":"https:\\/\\/scontent.example.cdninstagram.com\\/poster.jpg"}</script>',
                    ].join(''), { status: 200 });
                }
                if (url === sourceUrl) {
                    return new Response([
                        '<script>{"code" : "PosterOnlyReel","display_url":"https:\\/\\/scontent.example.cdninstagram.com\\/poster.jpg"}</script>',
                        '<script>{"code":"AdjacentReel","contentUrl":"https:\\/\\/scontent.example.cdninstagram.com\\/decoy.mp4"}</script>',
                    ].join(''), { status: 200 });
                }
                if (url.includes('vxinstagram.com/reel/PosterOnlyReel')) {
                    return new Response(
                        '<meta property="og:image" content="https://vxinstagram.com/generated/PosterOnlyReel.jpg">',
                        { status: 200 },
                    );
                }
                if (url.includes('kkinstagram.com/reel/PosterOnlyReel')) {
                    return new Response('poster', {
                        status: 206,
                        headers: { 'Content-Type': 'image/jpeg' },
                    });
                }
                if (url.includes('snapsave.app')) {
                    return new Response(snapSavePhotoResponse, { status: 200 });
                }
                throw new Error(`Unexpected request: ${url}`);
            };

            try {
                const response = await instagramHandler.handle(sourceUrl, env);

                assert.equal(response.success, false);
                assert.equal(response.data, undefined);
                assert.equal(
                    requested.some((request) => request.includes('snapsave.app')),
                    true,
                );
                assert.equal(requested.includes('https://internal.example/private.mp4'), false);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'instagramHandler never probes canonical Instagram CDN video',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            const sourceUrl = 'https://www.instagram.com/reel/BlockedCanonicalVideo/';
            const canonicalVideo = 'https://scontent.example.cdninstagram.com/blocked-reel.mp4?token=private';
            globalThis.fetch = async (input) => {
                const url = String(input);
                requested.push(url);
                if (url.includes('/p/BlockedCanonicalVideo/embed/captioned/')) {
                    return new Response([
                        '<span class="UsernameText">creator</span>',
                        '<script>{"video_url":"https:\\/\\/scontent.example.cdninstagram.com\\/blocked-reel.mp4?token=private","display_url":"https:\\/\\/scontent.example.cdninstagram.com\\/poster.jpg"}</script>',
                    ].join(''), { status: 200 });
                }
                if (url === sourceUrl) {
                    return new Response([
                        '<meta property="og:image" content="https://scontent.example.cdninstagram.com/poster.jpg" />',
                        '<script>{"code":"BlockedCanonicalVideo","contentUrl":"https:\\/\\/scontent.example.cdninstagram.com\\/blocked-reel.mp4?token=private"}</script>',
                    ].join(''), { status: 200 });
                }
                if (url === canonicalVideo) {
                    throw new Error('Canonical Instagram CDN video must not be probed');
                }
                if (url.includes('vxinstagram.com/reel/BlockedCanonicalVideo')) {
                    return new Response('', { status: 404 });
                }
                if (url.includes('kkinstagram.com/reel/BlockedCanonicalVideo')) {
                    return new Response('video-chunk', {
                        status: 206,
                        headers: { 'Content-Type': 'video/mp4' },
                    });
                }
                if (url.includes('snapsave.app')) {
                    return new Response('', { status: 503 });
                }
                throw new Error(`Unexpected request: ${url}`);
            };

            try {
                const response = await instagramHandler.handle(sourceUrl, env);

                assert.equal(response.success, true);
                assert.equal(response.source, 'fallback');
                assert.equal(
                    response.data?.video?.url,
                    'https://fixembed.app/video/instagram?url=https%3A%2F%2Fkkinstagram.com%2Freel%2FBlockedCanonicalVideo%2F',
                );
                assert.equal(requested.includes(canonicalVideo), false);
                assert.equal(
                    requested.some((request) => request.includes('snapsave.app')),
                    true,
                );
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'instagramHandler recovers the owner avatar from escaped reel metadata',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.includes('instagram.com/p/OwnerAvatarReel/embed/captioned')) {
                    return new Response([
                        '<span class="UsernameText">creator</span>',
                        '<div class="Caption">creator<br /><br />A reel caption</div>',
                        '<video src="https://scontent.example.cdninstagram.com/reel.mp4"></video>',
                        String.raw`<script>window.__data={\"music_metadata\":{\"profile_pic_url\":\"https:\\\/\\\/scontent.example.cdninstagram.com\\\/wrong-avatar.jpg\"},\"owner\":{\"id\":\"1\",\"username\":\"creator\",\"is_verified\":false,\"profile_pic_url\":\"https:\\\/\\\/scontent.example.cdninstagram.com\\\/owner-avatar.jpg?stp=dst-jpg_s100x100_tt6\u0026s=signed\",\"friendship_status\":{\"following\":false}}}</script>`,
                    ].join(''), { status: 200 });
                }
                if (url === 'https://scontent.example.cdninstagram.com/reel.mp4') {
                    return new Response('video-chunk', {
                        status: 206,
                        headers: { 'Content-Type': 'video/mp4' },
                    });
                }
                if (url.includes('vxinstagram.com/reel/OwnerAvatarReel')) {
                    return new Response(
                        '<meta property="og:video" content="https://vxinstagram.com/offload/OwnerAvatarReel/0.mp4">',
                        { status: 200 },
                    );
                }
                return new Response('', { status: 404 });
            };

            try {
                const response = await instagramHandler.handle(
                    'https://www.instagram.com/reel/OwnerAvatarReel/',
                    env,
                );
                assert.equal(response.success, true);
                assert.equal(
                    response.data?.authorAvatar,
                    'https://scontent.example.cdninstagram.com/owner-avatar.jpg?stp=dst-jpg_s100x100_tt6&s=signed',
                );
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'redditHandler recovers post data from Reddit embed HTML when JSON is forbidden',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input, init) => {
                const url = String(input);
                if (url.includes('/comments/') && url.includes('.json')) {
                    return new Response('blocked', { status: 403, statusText: 'Forbidden' });
                }
                if (url.includes('/about.json')) {
                    const cookie = new Headers(init?.headers).get('Cookie') || '';
                    if (!cookie.includes('loid=anonymous-session')) {
                        return new Response('blocked', { status: 403, statusText: 'Forbidden' });
                    }
                    return new Response(JSON.stringify({
                        data: {
                            community_icon: 'https://styles.redditmedia.com/t5_2t1qf/styles/communityIcon_fp81a2t5s9ch1.png?width=256&amp;s=signed',
                        },
                    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                }
                if (url.includes('/oembed?')) {
                    return new Response(JSON.stringify({
                        title: 'usage limits reset for the 5th time today',
                        author_name: 'Distinct_Ingenuity21',
                    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                }
                if (url.startsWith('https://embed.reddit.com/')) {
                    return new Response(`
                        <a href="https://www.reddit.com/r/codex/">
                            <img alt="subreddit icon" src="https://styles.redditmedia.com/t5_2t1qf/styles/communityIcon_fp81a2t5s9ch1.png?width=64&amp;height=64&amp;frame=1">
                        </a>
                        <a href="https://www.reddit.com/user/Distinct_Ingenuity21/">author</a>
                        <shreddit-embed-title>usage limits reset for the 5th time today</shreddit-embed-title>
                        <div id="t3_1utc8qv-post-rtjson-content" class="md">
                            <p>The complete post body isn't lost.</p>
                        </div>
                        <img src="https://preview.redd.it/example.png?width=591&amp;format=png">
                        <div data-testid="upvote"><faceplate-number number="218" pretty></faceplate-number></div>
                        <span>View 75 comments</span>
                        <script>{&quot;created_timestamp&quot;:1783900800000}</script>
                    `, {
                        status: 200,
                        headers: {
                            'Content-Type': 'text/html',
                            'Set-Cookie': 'loid=anonymous-session; Domain=.reddit.com; Path=/; Secure',
                        },
                    });
                }
                throw new Error(`Unexpected request: ${url}`);
            };

            try {
                const response = await redditHandler.handle(
                    'https://reddit.com/r/codex/comments/1utc8qv/usage_limits_reset_for_the_5th_time_today/',
                    env,
                );

                assert.equal(response.success, true);
                assert.equal(response.source, 'first-party');
                assert.equal(response.data?.title, 'r/codex • usage limits reset for the 5th time today');
                assert.equal(response.data?.authorName, 'u/Distinct_Ingenuity21');
                assert.equal(response.data?.description, "The complete post body isn't lost.");
                assert.equal(response.data?.authorAvatar, 'https://styles.redditmedia.com/t5_2t1qf/styles/communityIcon_fp81a2t5s9ch1.png?width=256&s=signed');
                assert.equal(response.data?.image, 'https://preview.redd.it/example.png?width=591&format=png');
                assert.match(response.data?.stats || '', /218/);
                assert.match(response.data?.stats || '', /75/);
                assert.equal(response.data?.timestamp, '2026-07-13T00:00:00.000Z');
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'redditHandler preserves complete self-post text with apostrophes from crawler HTML',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const postUrl = 'https://www.reddit.com/r/uBlockOrigin/comments/1vgcjg5/about_disgusting_facebook_devs/';
            const firstParagraph = "We won't support facebook any more. It's a disgusting anti-user site. All it does is watching open-source projects doing everything in public and counter them to deliver the malicious ads. Yep, the devs that receive 7-figure dollar salary is just doing this.";
            const secondParagraph = 'Users should give the most harsh feedbacks to them. Being submitted to them and keep going to the site and support it is the worst thing you can do.';

            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.includes('/comments/') && url.includes('.json')) {
                    return new Response('blocked', { status: 403, statusText: 'Forbidden' });
                }
                if (url.startsWith('https://old.reddit.com/')) {
                    return new Response(`
                        <meta name="description" content="# We won't support facebook any more. It's a disgusting anti-user site...">
                        <meta property="og:image" content="https://www.redditstatic.com/new-icon.png">
                        <div class="thing link" id="thing_t3_1vgcjg5"
                            data-author="paintboth1234"
                            data-subreddit="uBlockOrigin"
                            data-timestamp="1785947893000"
                            data-url="${postUrl}"
                            data-permalink="/r/uBlockOrigin/comments/1vgcjg5/about_disgusting_facebook_devs/"
                            data-comments-count="119"
                            data-score="1150"
                            data-nsfw="false">
                            <a class="title may-blank" href="${postUrl}">About disgusting Facebook devs</a>
                            <div class="usertext-body may-blank-within md-container">
                                <div class="md">
                                    <h1>${firstParagraph.replaceAll("'", '&#39;')}</h1>
                                    <h1>${secondParagraph}</h1>
                                </div>
                            </div>
                        </div>
                        <div class="child"></div>
                    `, { status: 200, headers: { 'Content-Type': 'text/html' } });
                }
                if (url === 'https://api.reddit.com/r/uBlockOrigin/about?raw_json=1') {
                    return new Response(JSON.stringify({ data: {} }), {
                        status: 200,
                        headers: { 'Content-Type': 'application/json' },
                    });
                }
                throw new Error(`Unexpected request: ${url}`);
            };

            try {
                const response = await redditHandler.handle(postUrl, env);

                assert.equal(response.success, true);
                assert.equal(response.data?.description, `# ${firstParagraph}\n\n# ${secondParagraph}`);
                assert.equal(response.data?.image, undefined);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'redditHandler recovers NSFW galleries from Reddit embed HTML',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const galleryImages = Array.from(
                { length: 7 },
                (_, index) => `https://preview.redd.it/gallery-${index + 1}.jpg?width=1080&format=pjpg&auto=webp&s=image-${index + 1}`,
            );

            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.includes('/comments/') && url.includes('.json')) {
                    return new Response('blocked', { status: 403, statusText: 'Forbidden' });
                }
                if (url.startsWith('https://old.reddit.com/')) {
                    return new Response('<html><title>Log in</title></html>', {
                        status: 200,
                        headers: { 'Content-Type': 'text/html' },
                    });
                }
                if (url.startsWith('https://embed.reddit.com/')) {
                    const gallery = galleryImages.map((image, index) => `
                        <li>
                            <img alt="gallery image ${index + 1}" class="h-full w-full object-contain"
                                loading="lazy" fetchpriority="${index === 0 ? 'auto' : 'low'}"
                                src="${image.replace(/&/g, '&amp;')}"
                                srcset="${image.replace(/&/g, '&amp;')} 1080w">
                        </li>
                    `).join('');
                    return new Response(`
                        <a href="https://www.reddit.com/r/unstable_diffusion/">
                            <img alt="subreddit icon" src="https://styles.redditmedia.com/subreddit-icon.png">
                        </a>
                        <a href="https://www.reddit.com/user/gallery_author/">author</a>
                        <shreddit-embed-title>Gallery post</shreddit-embed-title>
                        <gallery-carousel post-id="t3_nsfw123">
                            <shreddit-aspect-ratio is-nsfw-blocked is-embed>
                                <ol>${gallery}</ol>
                            </shreddit-aspect-ratio>
                        </gallery-carousel>
                    `, {
                        status: 200,
                        headers: { 'Content-Type': 'text/html' },
                    });
                }
                if (url.includes('/about')) {
                    return new Response(JSON.stringify({
                        data: {
                            community_icon: 'https://styles.redditmedia.com/subreddit-icon.png',
                        },
                    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                }
                throw new Error(`Unexpected request: ${url}`);
            };

            try {
                const response = await redditHandler.handle(
                    'https://reddit.com/r/unstable_diffusion/comments/nsfw123/gallery_post/',
                    env,
                );

                assert.equal(response.success, true);
                assert.equal(response.data?.image, undefined);
                assert.deepEqual(response.data?.images, galleryImages);
                assert.equal(response.data?.sensitive, true);
                assert.deepEqual(response.data?.sensitivityTypes, ['nsfw']);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'redditHandler prefers direct Reddit image media across source paths',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const directImageUrl = 'https://i.redd.it/f1kl5zwvy7eh1.jpeg';
            const blockedThumbnailUrl = 'https://preview.redd.it/f1kl5zwvy7eh1.jpeg?width=140&height=140&crop=1:1,smart&auto=webp';
            const postPath = '/r/soccer/comments/1v0w99k/conmebol_poster_ahead_of_the_world_cup_final_today/';
            const jsonPost = [{
                data: {
                    children: [{
                        data: {
                            title: 'CONMEBOL poster ahead of the World Cup final today',
                            author: 'enterpriseF-love',
                            subreddit: 'soccer',
                            permalink: postPath,
                            url: directImageUrl,
                            score: 3521,
                            num_comments: 676,
                            created_utc: 1784481360,
                            preview: {
                                images: [{
                                    source: {
                                        url: blockedThumbnailUrl.replace(/&/g, '&amp;'),
                                        width: 140,
                                        height: 140,
                                    },
                                }],
                            },
                        },
                    }],
                },
            }];
            const sourcePaths = [
                {
                    name: 'crawler',
                    postUrl: `https://old.reddit.com${postPath}`,
                    jsonStatus: 403,
                },
                {
                    name: 'JSON',
                    postUrl: `https://www.reddit.com${postPath}`,
                    jsonStatus: 200,
                },
            ];

            try {
                for (const sourcePath of sourcePaths) {
                    globalThis.fetch = async (input) => {
                        const url = String(input);
                        if (url.includes('/comments/') && url.includes('.json')) {
                            return sourcePath.jsonStatus === 200
                                ? new Response(JSON.stringify(jsonPost), {
                                    status: 200,
                                    headers: { 'Content-Type': 'application/json' },
                                })
                                : new Response('blocked', { status: 403, statusText: 'Forbidden' });
                        }
                        if (url.startsWith('https://old.reddit.com/')) {
                            return new Response(`
                                <meta property="og:image" content="${blockedThumbnailUrl.replace(/&/g, '&amp;')}">
                                <div class="thing link" id="thing_t3_1v0w99k"
                                    data-author="enterpriseF-love"
                                    data-subreddit="soccer"
                                    data-timestamp="1784481360000"
                                    data-url="${directImageUrl}"
                                    data-permalink="${postPath}"
                                    data-comments-count="676"
                                    data-score="3521"
                                    data-nsfw="false">
                                    <a class="title may-blank outbound" href="${directImageUrl}">CONMEBOL poster ahead of the World Cup final today</a>
                                </div>
                            `, {
                                status: 200,
                                headers: { 'Content-Type': 'text/html' },
                            });
                        }
                        if (url === 'https://api.reddit.com/r/soccer/about?raw_json=1') {
                            return new Response(JSON.stringify({
                                data: {
                                    community_icon: 'https://styles.redditmedia.com/soccer-ball-community-icon.png',
                                },
                            }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                        }
                        if (url.includes('/about.json')) {
                            return new Response('blocked', { status: 403, statusText: 'Forbidden' });
                        }
                        throw new Error(`Unexpected request: ${url}`);
                    };

                    const response = await redditHandler.handle(sourcePath.postUrl, env);

                    assert.equal(response.success, true, `${sourcePath.name} recovery should succeed`);
                    assert.equal(response.data?.image, directImageUrl, `${sourcePath.name} recovery should use direct media`);
                    assert.equal(response.data?.sections, undefined, `${sourcePath.name} recovery should not add an article card`);
                }
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'redditHandler recovers gallery media instead of a stale crawler preview',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const shareUrl = 'https://www.reddit.com/r/DinoCrisis/s/3jwGAjAZpO';
            const postPath = '/r/DinoCrisis/comments/1uxuf14/check_out_this_hidden_gem_ive_been_wishlisting/';
            const canonicalUrl = `https://www.reddit.com${postPath}`;
            const fullTitle = 'Check out this hidden gem Ive been wishlisting for years im so hyped for it , dino crisis vibes are all over the place here!';
            const fullDescription = "Check out the trailer; it's jolly good! [https://www.youtube.com/watch?v=ZbhdQdJX4u8](https://www.youtube.com/watch?v=ZbhdQdJX4u8)";
            const galleryImages = [
                'https://preview.redd.it/g7v6v7j29jdh1.png?width=960&format=png&auto=webp&s=first',
                'https://preview.redd.it/7lyytbj29jdh1.png?width=960&format=png&auto=webp&s=second',
            ];

            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url === shareUrl) {
                    return new Response('', {
                        status: 302,
                        headers: { Location: canonicalUrl },
                    });
                }
                if (url.includes('/comments/') && url.includes('.json')) {
                    return new Response('blocked', { status: 403, statusText: 'Forbidden' });
                }
                if (url.startsWith('https://old.reddit.com/')) {
                    return new Response(`
                        <meta name="description" content="${fullDescription}">
                        <meta property="og:image" content="https://external-preview.redd.it/stale.png?width=1200&amp;s=expired">
                        <a class="gallery-item-thumbnail-link" data-position="0"
                            href="https://preview.redd.it/unrelated-promoted-post.png">unrelated</a>
                        <div class="thing link" id="thing_t3_1uxuf14"
                            data-author="Independent_Egg_1854"
                            data-subreddit="DinoCrisis"
                            data-timestamp="1784182121000"
                            data-url="https://www.reddit.com/gallery/1uxuf14"
                            data-permalink="${postPath}"
                            data-comments-count="34"
                            data-score="492"
                            data-nsfw="false">
                            <a class="title may-blank outbound" href="https://www.reddit.com/gallery/1uxuf14">${fullTitle}</a>
                        </div>
                        <div class="gallery-preview">
                            <a class="may-blank gallery-item-thumbnail-link" data-position="1"
                                href="${galleryImages[0].replace(/&/g, '&amp;')}">first</a>
                        </div>
                        <div class="gallery-padding">${'x'.repeat(20_100)}</div>
                        <div class="gallery-preview">
                            <a class="may-blank gallery-item-thumbnail-link"
                                href="${galleryImages[1].replace(/&/g, '&amp;')}">second</a>
                        </div>
                        <div class="child"></div>
                        <a class="gallery-item-thumbnail-link" data-position="3"
                            href="https://preview.redd.it/unrelated-related-post.png">unrelated</a>
                    `, { status: 200, headers: { 'Content-Type': 'text/html' } });
                }
                if (url === 'https://api.reddit.com/r/DinoCrisis/about?raw_json=1') {
                    return new Response(JSON.stringify({
                        data: {
                            community_icon: 'https://styles.redditmedia.com/dino-crisis.png',
                        },
                    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                }
                if (url.includes('/about.json')) {
                    return new Response('blocked', { status: 403, statusText: 'Forbidden' });
                }
                throw new Error(`Unexpected request: ${url}`);
            };

            try {
                const response = await redditHandler.handle(shareUrl, env);

                assert.equal(response.success, true);
                assert.equal(response.data?.title, `r/DinoCrisis \u2022 ${fullTitle}`);
                assert.equal(response.data?.description, fullDescription);
                assert.deepEqual(response.data?.images, galleryImages);
                assert.equal(response.data?.image, undefined);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'redditHandler recovers playable Reddit video with audio from packaged media',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const shareUrl = 'https://www.reddit.com/r/marvelrivals/s/HWuXlcFC1A';
            const postPath = '/r/marvelrivals/comments/1vclj7w/avengers_vs_ultron_animation_by_sarpsarter/';
            const canonicalUrl = `https://www.reddit.com${postPath}`;
            const posterUrl = 'https://external-preview.redd.it/video-poster.png?width=1200&auto=webp';
            const manifestUrl = 'https://v.redd.it/99iz27q26rgh1/DASHPlaylist.mpd?a=signed&v=1';
            const embedUrl = 'https://embed.reddit.com/r/marvelrivals/comments/1vclj7w/';
            const muxedVideoUrl = 'https://packaged-media.redd.it/99iz27q26rgh1/pb/m2-res_720p.mp4?m=DASHPlaylist.mpd&c=wh_ben_en&var=sgpssan&v=1&e=1785636000&s=signed720';
            const requested: string[] = [];

            globalThis.fetch = async (input) => {
                const url = String(input);
                requested.push(url);
                if (url === shareUrl) {
                    return new Response('', {
                        status: 301,
                        headers: { Location: canonicalUrl },
                    });
                }
                if (url.includes('/comments/') && url.includes('.json')) {
                    return new Response('blocked', { status: 403, statusText: 'Forbidden' });
                }
                if (url.startsWith('https://old.reddit.com/')) {
                    return new Response(`
                        <meta name="description" content="A playable Reddit video">
                        <meta property="og:image" content="${posterUrl.replace(/&/g, '&amp;')}">
                        <div class="thing link" id="thing_t3_1vclj7w"
                            data-author="nemesisdelta24"
                            data-subreddit="marvelrivals"
                            data-timestamp="1785585663000"
                            data-url="https://v.redd.it/99iz27q26rgh1"
                            data-permalink="${postPath}"
                            data-comments-count="16"
                            data-score="913"
                            data-nsfw="false">
                            <a class="title may-blank outbound" href="https://v.redd.it/99iz27q26rgh1">Avengers vs. ULTRON! Animation By @SarpSarter</a>
                            <div id="video-1vclj7w"
                                data-mpd-url="${manifestUrl.replace(/&/g, '&amp;')}"
                                data-video-height="486"
                                data-video-width="864"></div>
                        </div>
                        <div class="child"></div>
                    `, { status: 200, headers: { 'Content-Type': 'text/html' } });
                }
                if (url === manifestUrl) {
                    return new Response(`
                        <MPD>
                            <Period>
                                <AdaptationSet contentType="video">
                                    <Representation bandwidth="840136" height="360" mimeType="video/mp4" width="640">
                                        <BaseURL>CMAF_360.mp4</BaseURL>
                                    </Representation>
                                    <Representation bandwidth="2557152" height="720" mimeType="video/mp4" width="1280">
                                        <BaseURL>CMAF_720.mp4</BaseURL>
                                    </Representation>
                                    <Representation bandwidth="5000000" height="1080" mimeType="video/mp4" width="1920">
                                        <BaseURL>https://example.com/untrusted-video.mp4</BaseURL>
                                    </Representation>
                                </AdaptationSet>
                                <AdaptationSet contentType="audio">
                                    <Representation bandwidth="132913" mimeType="audio/mp4">
                                        <BaseURL>CMAF_AUDIO_128.mp4</BaseURL>
                                    </Representation>
                                </AdaptationSet>
                            </Period>
                        </MPD>
                    `, { status: 200, headers: { 'Content-Type': 'application/dash+xml' } });
                }
                if (url === embedUrl) {
                    return new Response(`
                        <div data-testid="video-content">
                            {&quot;mediaSources&quot;:[
                                {&quot;source&quot;:{&quot;url&quot;:&quot;https://packaged-media.redd.it/99iz27q26rgh1/pb/m2-res_360p.mp4?m=DASHPlaylist.mpd&amp;c=wh_ben_en&amp;v=1&quot;,&quot;dimensions&quot;:{&quot;width&quot;:640,&quot;height&quot;:360},&quot;videoCodec&quot;:&quot;H264&quot;}},
                                {&quot;source&quot;:{&quot;bitrateBps&quot;:2557152,&quot;dimensions&quot;:{&quot;height&quot;:720,&quot;width&quot;:1280},&quot;url&quot;:&quot;${muxedVideoUrl.replace(/&/g, '&amp;')}&quot;,&quot;videoCodec&quot;:&quot;H264&quot;}},
                                {&quot;source&quot;:{&quot;url&quot;:&quot;https://example.com/untrusted-1080p.mp4?m=DASHPlaylist.mpd&quot;,&quot;dimensions&quot;:{&quot;width&quot;:1920,&quot;height&quot;:1080},&quot;videoCodec&quot;:&quot;H264&quot;}}
                            ]}
                        </div>
                    `, { status: 200, headers: { 'Content-Type': 'text/html' } });
                }
                if (url === 'https://api.reddit.com/r/marvelrivals/about?raw_json=1') {
                    return new Response(JSON.stringify({ data: {} }), {
                        status: 200,
                        headers: { 'Content-Type': 'application/json' },
                    });
                }
                throw new Error(`Unexpected request: ${url}`);
            };

            try {
                const response = await redditHandler.handle(shareUrl, env);

                assert.equal(response.success, true);
                assert.deepEqual(response.data?.video, {
                    url: muxedVideoUrl,
                    width: 1280,
                    height: 720,
                    thumbnail: posterUrl,
                });
                assert.equal(response.data?.image, undefined);
                assert.equal(requested.includes(embedUrl), true);
                assert.equal(requested.includes(manifestUrl), false);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'redditHandler serves Reddit video with audio when packaged media is blocked',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const postPath = '/r/marvelrivals/comments/1vclj7w/avengers_vs_ultron_animation_by_sarpsarter/';
            const manifestUrl = 'https://v.redd.it/99iz27q26rgh1/DASHPlaylist.mpd?a=signed&v=1';
            const dashManifest = (audio: boolean) => `
                <MPD><Period>
                    <AdaptationSet contentType="video">
                        <Representation bandwidth="840136" height="360" mimeType="video/mp4" width="640"><BaseURL>CMAF_360.mp4</BaseURL></Representation>
                        <Representation bandwidth="2557152" height="720" mimeType="video/mp4" width="1280"><BaseURL>CMAF_720.mp4</BaseURL></Representation>
                    </AdaptationSet>
                    ${audio ? `<AdaptationSet contentType="audio">
                        <Representation bandwidth="67463" mimeType="audio/mp4"><BaseURL>CMAF_AUDIO_64.mp4</BaseURL></Representation>
                        <Representation bandwidth="132913" mimeType="audio/mp4"><BaseURL>CMAF_AUDIO_128.mp4</BaseURL></Representation>
                        <Representation bandwidth="999999" mimeType="audio/mp4"><BaseURL>https://example.com/untrusted-audio.mp4</BaseURL></Representation>
                    </AdaptationSet>` : ''}
                </Period></MPD>`;

            for (const [hasAudio, expectedUrl] of [
                [true, 'https://fixembed.app/video/reddit?id=99iz27q26rgh1&video=CMAF_720.mp4&audio=CMAF_AUDIO_128.mp4'],
                [false, 'https://v.redd.it/99iz27q26rgh1/CMAF_720.mp4'],
            ] as const) {
                globalThis.fetch = async (input) => {
                    const url = String(input);
                    if (url.includes('.json') || url.startsWith('https://embed.reddit.com/')) {
                        return new Response("You've been blocked by network security.", { status: 403 });
                    }
                    if (url.startsWith('https://old.reddit.com/')) {
                        return new Response(`
                            <div class="thing link" id="thing_t3_1vclj7w" data-author="nemesisdelta24"
                                data-url="https://v.redd.it/99iz27q26rgh1" data-permalink="${postPath}">
                                <a class="title may-blank" href="https://v.redd.it/99iz27q26rgh1">Avengers vs. ULTRON!</a>
                                <div data-mpd-url="${manifestUrl.replace(/&/g, '&amp;')}"></div>
                            </div>
                            <div class="child"></div>
                        `, { status: 200, headers: { 'Content-Type': 'text/html' } });
                    }
                    if (url === manifestUrl) {
                        return new Response(dashManifest(hasAudio), {
                            status: 200,
                            headers: { 'Content-Type': 'application/dash+xml' },
                        });
                    }
                    if (url.startsWith('https://api.reddit.com/')) {
                        return new Response(JSON.stringify({ data: {} }), { status: 200 });
                    }
                    throw new Error(`Unexpected request: ${url}`);
                };

                try {
                    const response = await redditHandler.handle(`https://www.reddit.com${postPath}`, env);
                    assert.equal(response.success, true);
                    assert.equal(response.data?.video?.url, expectedUrl);
                    assert.equal(response.data?.video?.height, 720);
                } finally {
                    globalThis.fetch = originalFetch;
                }
            }
        },
    },
    {
        name: 'redditHandler keeps legacy Reddit video with audio from oversized crawler pages behind share links',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const postPath = '/r/aww/comments/ao392q/i_still_laugh_when_i_see_this_video_the_cats/';
            const manifestUrl = 'https://v.redd.it/s93jlji745f21/DASHPlaylist.mpd?a=signed&v=1&f=sd';
            const posterUrl = 'https://external-preview.redd.it/legacy-poster.png?format=pjpg&auto=webp&s=signed';
            // Popular posts carry hundreds of KB of comments after the post block.
            const comments = '<div class="comment"><p>so funny</p></div>\n'.repeat(16_000);
            const crawlerPage = `
                <head><meta property="og:image" content="${posterUrl.replace(/&/g, '&amp;')}"></head>
                <div class=" thing id-t3_ao392q odd gilded link " id="thing_t3_ao392q"
                    data-author="rokkafox" data-subreddit="aww" data-timestamp="1549542666000"
                    data-url="https://v.redd.it/s93jlji745f21" data-permalink="${postPath}"
                    data-comments-count="236" data-score="17026" data-nsfw="false" data-spoiler="false">
                    <a class="title may-blank" href="https://v.redd.it/s93jlji745f21">I still laugh when I see this video, the cat&#39;s reaction is hilarious!</a>
                    <div class="media-preview" data-mpd-url="${manifestUrl.replace(/&/g, '&amp;')}"></div>
                </div>
                <div class="commentarea"><div class="child">${comments}</div></div>`;
            assert.ok(new TextEncoder().encode(crawlerPage).byteLength > 600_000);
            const legacyManifest = (audio: boolean) => `
                <MPD><Period>
                    <AdaptationSet>
                        <Representation bandwidth="781802" height="360" mimeType="video/mp4" width="480"><BaseURL>DASH_360</BaseURL></Representation>
                        <Representation bandwidth="590169" height="240" mimeType="video/mp4" width="320"><BaseURL>DASH_240</BaseURL></Representation>
                    </AdaptationSet>
                    ${audio ? `<AdaptationSet>
                        <Representation bandwidth="129909" mimeType="audio/mp4"><BaseURL>audio</BaseURL></Representation>
                    </AdaptationSet>` : ''}
                </Period></MPD>`;

            for (const [shareUrl, hasAudio, expectedUrl] of [
                ['https://www.reddit.com/r/aww/s/uTcEAsBqTj', true, 'https://fixembed.app/video/reddit?id=s93jlji745f21&video=DASH_360&audio=audio'],
                ['https://www.reddit.com/r/aww/s/5m7Uqoywhv', true, 'https://fixembed.app/video/reddit?id=s93jlji745f21&video=DASH_360&audio=audio'],
                ['https://www.reddit.com/r/aww/s/uTcEAsBqTj', false, 'https://v.redd.it/s93jlji745f21/DASH_360'],
            ] as const) {
                globalThis.fetch = async (input) => {
                    const url = String(input);
                    if (url === shareUrl) {
                        return new Response('', {
                            status: 301,
                            headers: { Location: `https://www.reddit.com${postPath}?share_id=abc&utm_source=share&utm_medium=ios_app` },
                        });
                    }
                    if (url.includes('.json') || url.startsWith('https://embed.reddit.com/')) {
                        return new Response("You've been blocked by network security.", { status: 403 });
                    }
                    if (url === 'https://old.reddit.com/r/aww/comments/ao392q/') {
                        return new Response(crawlerPage, { status: 200, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
                    }
                    if (url === manifestUrl) {
                        return new Response(legacyManifest(hasAudio), {
                            status: 200,
                            headers: { 'Content-Type': 'application/dash+xml' },
                        });
                    }
                    if (url.startsWith('https://api.reddit.com/')) {
                        return new Response(JSON.stringify({ data: {} }), { status: 200 });
                    }
                    if (url.startsWith('https://www.reddit.com/oembed')) {
                        return new Response(JSON.stringify({ title: 'oEmbed title only', author_name: 'rokkafox' }), { status: 200 });
                    }
                    throw new Error(`Unexpected request: ${url}`);
                };

                try {
                    const response = await redditHandler.handle(shareUrl, env);
                    assert.equal(response.success, true);
                    assert.equal(response.data?.title, "r/aww • I still laugh when I see this video, the cat's reaction is hilarious!");
                    assert.equal(response.data?.url, `https://www.reddit.com${postPath}`);
                    assert.deepEqual(response.data?.video, {
                        url: expectedUrl,
                        width: 480,
                        height: 360,
                        thumbnail: posterUrl,
                    });
                    assert.equal(response.data?.image, undefined);
                    assert.equal(response.data?.timestamp, '2019-02-07T12:31:06.000Z');
                } finally {
                    globalThis.fetch = originalFetch;
                }
            }
        },
    },
    {
        name: 'redditHandler recovers current link-post metadata and the article preview image',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            const articleUrl = 'https://www.bbc.com/sport/football/articles/c24m30v0gy9o';
            const articleImage = 'https://ichef.bbci.co.uk/ace/branded_sport/1200/article.jpg';
            globalThis.fetch = async (input, init) => {
                const url = String(input);
                requested.push(url);
                if (url.includes('/comments/') && url.includes('.json')) {
                    return new Response('blocked', { status: 403, statusText: 'Forbidden' });
                }
                if (url === 'https://api.reddit.com/r/soccer/about?raw_json=1') {
                    assert.match(new Headers(init?.headers).get('User-Agent') || '', /Discordbot/);
                    return new Response(JSON.stringify({
                        data: {
                            community_icon: 'https://styles.redditmedia.com/soccer-ball-community-icon.png?width=256&amp;s=signed',
                            header_img: 'https://a.thumbs.redditmedia.com/soccer-header-art.jpg',
                        },
                    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                }
                if (url.includes('/about.json')) {
                    return new Response('blocked', { status: 403, statusText: 'Forbidden' });
                }
                if (url.startsWith('https://embed.reddit.com/')) {
                    return new Response('blocked', { status: 403, statusText: 'Forbidden' });
                }
                if (url.startsWith('https://old.reddit.com/')) {
                    assert.match(new Headers(init?.headers).get('User-Agent') || '', /Discordbot/);
                    return new Response(`
                        <meta property="og:image" content="https://external-preview.redd.it/article.jpeg?width=140&amp;height=78">
                        <img id="header-img" src="//a.thumbs.redditmedia.com/soccer-header-art.jpg" alt="soccer">
                        <div class="thing link" id="thing_t3_1v0mvcg"
                            data-author="Commonmispelingbot"
                            data-subreddit="soccer"
                            data-timestamp="1784456384317"
                            data-url="${articleUrl}"
                            data-permalink="/r/soccer/comments/1v0mvcg/world_cup_2026_hydration_breaks_not_popular_and/"
                            data-comments-count="318"
                            data-score="3337"
                            data-nsfw="false">
                            <a class="title may-blank outbound" href="${articleUrl}">World Cup 2026: Hydration breaks not popular and Fifa will review, says Arsene Wenger</a>
                        </div>
                    `, {
                        status: 200,
                        headers: {
                            'Content-Type': 'text/html',
                            'Set-Cookie': 'loid=anonymous-session; Domain=.reddit.com; Path=/; Secure',
                        },
                    });
                }
                if (url === articleUrl) {
                    assert.equal(init?.redirect, 'manual');
                    return new Response(
                        `<meta data-rh="true" property="og:image" content="${articleImage}"/>`,
                        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
                    );
                }
                throw new Error(`Unexpected request: ${url}`);
            };

            try {
                const response = await redditHandler.handle(
                    'https://www.reddit.com/r/soccer/comments/1v0mvcg/world_cup_2026_hydration_breaks_not_popular_and/',
                    env,
                );

                assert.equal(response.success, true);
                assert.equal(
                    response.data?.title,
                    'r/soccer \u2022 World Cup 2026: Hydration breaks not popular and Fifa will review, says Arsene Wenger',
                );
                assert.equal(response.data?.authorName, 'u/Commonmispelingbot');
                assert.equal(
                    response.data?.authorAvatar,
                    'https://styles.redditmedia.com/soccer-ball-community-icon.png?width=256&s=signed',
                );
                assert.equal(response.data?.image, articleImage);
                assert.match(response.data?.stats || '', /3\.3K/);
                assert.match(response.data?.stats || '', /318/);
                assert.equal(response.data?.timestamp, '2026-07-19T10:19:44.317Z');
                assert.equal(response.data?.sections?.[0]?.kind, 'link-card');
                assert.equal(response.data?.sections?.[0]?.url, articleUrl);
                assert.equal(requested.includes(articleUrl), true);
                assert.equal(
                    requested.includes('https://api.reddit.com/r/soccer/about?raw_json=1'),
                    true,
                );
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'redditHandler does not fetch article previews from private destinations',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            globalThis.fetch = async (input) => {
                const url = String(input);
                requested.push(url);
                if (url.includes('/comments/') && url.includes('.json')) {
                    return new Response('blocked', { status: 403, statusText: 'Forbidden' });
                }
                if (url.startsWith('https://embed.reddit.com/')) {
                    return new Response(`
                        <shreddit-screenview-data data="{&quot;post&quot;:{&quot;url&quot;:&quot;https://127.0.0.1/private&quot;,&quot;created_timestamp&quot;:1784456384317,&quot;type&quot;:&quot;link&quot;}}"></shreddit-screenview-data>
                        <a href="https://www.reddit.com/user/example/">author</a>
                        <h1>Private destination</h1>
                    `, { status: 200 });
                }
                if (url.includes('/about.json') || url.includes('/oembed?')) {
                    return new Response('blocked', { status: 403, statusText: 'Forbidden' });
                }
                throw new Error(`Unsafe article preview request: ${url}`);
            };

            try {
                const response = await redditHandler.handle(
                    'https://www.reddit.com/r/example/comments/unsafe/private_destination/',
                    env,
                );

                assert.equal(response.success, true);
                assert.equal(
                    requested.some((url) => url.startsWith('https://127.0.0.1/')),
                    false,
                );
                assert.equal(response.data?.image, undefined);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'bilibiliHandler recovers API rejection from official mobile page state',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            globalThis.fetch = async (input) => {
                const url = String(input);
                requested.push(url);
                if (url.startsWith('https://api.bilibili.com/')) {
                    return new Response('blocked', { status: 412 });
                }
                if (url === 'https://m.bilibili.com/video/BV1xx411c7mD') {
                    const state = {
                        video: {
                            viewInfo: {
                                title: 'Mobile video',
                                desc: 'Official page description',
                                pic: '//i0.hdslb.com/mobile-video.jpg',
                                pubdate: 1783987200,
                                owner: { name: 'Mobile creator', mid: 42, face: '//i0.hdslb.com/mobile-avatar.jpg' },
                                stat: { view: 98765, reply: 321, coin: 456, favorite: 1000, share: 42, like: 5000 },
                            },
                        },
                    };
                    return new Response(`<script>window.__INITIAL_STATE__=${JSON.stringify(state)};</script>`, {
                        status: 200,
                        headers: { 'Content-Type': 'text/html; charset=utf-8' },
                    });
                }
                if (url.includes('vxbilibili.com/video/')) {
                    return new Response('fallback unavailable', { status: 503 });
                }
                throw new Error(`Unexpected request: ${url}`);
            };
            try {
                const response = await bilibiliHandler.handle(
                    'https://www.bilibili.com/video/BV1xx411c7mD',
                    env,
                );
                assert.equal(requested.includes('https://m.bilibili.com/video/BV1xx411c7mD'), true);
                assert.equal(requested.some((url) => url.includes('vxbilibili.com/video/')), true);
                assert.equal(response.success, true);
                assert.equal(response.source, 'first-party');
                assert.equal(response.data?.title, 'Mobile video');
                assert.equal(response.data?.authorName, 'Mobile creator');
                assert.equal(response.data?.authorAvatar, 'https://i0.hdslb.com/mobile-avatar.jpg');
                assert.equal(response.data?.image, 'https://i0.hdslb.com/mobile-video.jpg');
                assert.equal(response.data?.stats, '💬 321 ❤️ 5K 👁️ 98.8K 🪙 456 🔖 1K 🔁 42');
                assert.equal(response.data?.timestamp, new Date(1783987200 * 1000).toISOString());
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'instagramHandler derives the post time without a duplicate canonical request',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            globalThis.fetch = async (input) => {
                requested.push(String(input));
                return new Response(
                    '<script>{"username":"creator","display_url":"https:\\/\\/scontent.example.com\\/photo.jpg","text":"Caption"}</script>',
                    { status: 200 },
                );
            };
            try {
                const response = await instagramHandler.handle(
                    'https://www.instagram.com/p/DadSNf5EdUy/',
                    env,
                );
                assert.equal(response.success, true);
                assert.equal(response.data?.timestamp, '2026-07-06T16:08:03.275Z');
                assert.deepEqual(requested, [
                    'https://www.instagram.com/p/DadSNf5EdUy/embed/captioned/',
                ]);
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'instagramHandler bounds the native Instagram request with an abort signal',
        run: async () => {
            const originalFetch = globalThis.fetch;
            let nativeSignal: AbortSignal | null | undefined;
            globalThis.fetch = async (input, init) => {
                if (String(input).includes('/embed/captioned/')) {
                    nativeSignal = init?.signal;
                    return new Response(
                        '<script>{"username":"creator","taken_at":1783969200,"display_url":"https:\\/\\/scontent.example.com\\/photo.jpg","text":"Caption"}</script>',
                        { status: 200 },
                    );
                }
                throw new Error(`Unexpected request: ${String(input)}`);
            };
            try {
                const response = await instagramHandler.handle(
                    'https://www.instagram.com/p/ABC123/',
                    env,
                );
                assert.equal(response.success, true);
                assert.equal(nativeSignal instanceof AbortSignal, true);
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'instagramHandler reuses first-party metadata for carousel recovery',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            globalThis.fetch = async (input) => {
                const url = String(input);
                requested.push(url);
                if (url.includes('/p/DadSNf5EdUy/embed/captioned/')) {
                    return new Response([
                        '<span class="UsernameText">creator</span>',
                        '<div class="Caption">creator<br /><br />Carousel caption</div>',
                    ].join(''), { status: 200 });
                }
                if (url.includes('vxinstagram.com/p/DadSNf5EdUy')) {
                    return new Response([
                        '<meta property="og:image" content="https://vxinstagram.com/generated/DadSNf5EdUy.jpg">',
                        '<meta property="og:description" content="Carousel caption">',
                    ].join(''), { status: 200 });
                }
                throw new Error(`Unexpected request: ${url}`);
            };
            try {
                const response = await instagramHandler.handle(
                    'https://www.instagram.com/p/DadSNf5EdUy/',
                    env,
                );
                assert.equal(response.success, true);
                assert.equal(response.source, 'fallback');
                assert.equal(response.data?.authorName, 'creator');
                assert.equal(response.data?.authorHandle, '@creator');
                assert.equal(response.data?.image, 'https://vxinstagram.com/generated/DadSNf5EdUy.jpg');
                assert.equal(
                    requested.filter((request) => request.includes('/embed/captioned/')).length,
                    1,
                );
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'instagramHandler preserves first-party metadata when media recovery is unavailable',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            globalThis.fetch = async (input) => {
                const url = String(input);
                requested.push(url);
                if (url.includes('/p/DadSNf5EdUy/embed/captioned/')) {
                    return new Response([
                        '<span class="UsernameText">creator</span>',
                        '<div class="Caption">creator<br /><br />Caption without exposed media</div>',
                    ].join(''), { status: 200 });
                }
                if (url.includes('vxinstagram.com')) {
                    return new Response('', { status: 404 });
                }
                if (url.includes('kkinstagram.com')) {
                    return new Response('', { status: 404 });
                }
                if (url.includes('snapsave.app')) {
                    return new Response('', { status: 503 });
                }
                throw new Error(`Unexpected request: ${url}`);
            };
            try {
                const response = await instagramHandler.handle(
                    'https://www.instagram.com/p/DadSNf5EdUy/',
                    env,
                );
                assert.equal(response.success, true);
                assert.equal(response.source, 'first-party');
                assert.equal(response.data?.authorName, 'creator');
                assert.equal(response.data?.caption, 'Caption without exposed media');
                assert.equal(
                    requested.filter((request) => request.includes('/embed/captioned/')).length,
                    1,
                );
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'bilibiliHandler recovers complete cards from minified BiliFix metadata',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            globalThis.fetch = async (input) => {
                const url = String(input);
                requested.push(url);
                if (url.includes('api.bilibili.com/x/web-interface/view')) {
                    return new Response('Precondition Failed', { status: 412 });
                }
                if (url.includes('vxbilibili.com/video/')) {
                    return new Response(
                        '<meta content="BiliFix / vxbilibili.com\n📺53.7萬 👍2.3萬 🪙927 ⭐6931 📤1843"property=og:site_name>'
                        + '<meta content=最棒的更新就得配上最多的bug！ property=og:title>'
                        + '<meta content=http://i1.hdslb.com/video.jpg property=og:image>'
                        + '<meta content="https://media.vxbilibili.com/video/BV1p3Nc6pEoP/1"property=og:video>'
                        + '<meta content=2026-07-14T08:00:00+08:00 name=pubdate property=article:published_time>',
                        { status: 200 },
                    );
                }
                if (url === 'https://m.bilibili.com/video/BV1p3Nc6pEoP') {
                    return new Response('<script>{"pubdate":1783987200}</script>', { status: 200 });
                }
                if (url.includes('api.bilibili.com/x/web-interface/wbi/search/type')) {
                    return Response.json({ code: 0, data: { result: [
                        { bvid: 'BV1p3Nc6pEoP', pubdate: 1783987200 },
                    ] } });
                }
                if (url.includes('vxbilibili.com/oembed/video')) {
                    return new Response(JSON.stringify({
                        title: '最棒的更新就得配上最多的bug！',
                        author_name: '这里是莱里',
                        author_url: 'https://space.bilibili.com/37093763',
                    }), { status: 200 });
                }
                throw new Error(`Unexpected request: ${url}`);
            };

            try {
                const response = await bilibiliHandler.handle(
                    'https://www.bilibili.com/video/BV1p3Nc6pEoP/',
                    env,
                );

                assert.equal(response.success, true);
                assert.equal(response.data?.title, '最棒的更新就得配上最多的bug！');
                assert.equal(response.data?.authorName, '这里是莱里');
                assert.equal(response.data?.authorUrl, 'https://space.bilibili.com/37093763');
                assert.equal(response.data?.image, 'https://i1.hdslb.com/video.jpg');
                assert.match(response.data?.video?.url || '', /^https:\/\/fixembed\.app\/proxy\/bilibili\?/);
                assert.equal(response.data?.timestamp, '2026-07-14T00:00:00.000Z');
                assert.equal(response.data?.stats, '👁️ 53.7萬 ❤️ 2.3萬 🪙 927 🔖 6931 🔁 1843');
                assert.equal(requested.some((url) => url.includes('/oembed/video')), true);
                assert.equal(requested.some((url) => url.includes('lang=zh-cn')), true);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'bilibiliHandler overlaps mobile and BiliFix recovery requests',
        run: async () => {
            const originalFetch = globalThis.fetch;
            let releaseMobile: (() => void) | undefined;
            let markMobileStarted: (() => void) | undefined;
            let releaseHtml: (() => void) | undefined;
            let markHtmlStarted: (() => void) | undefined;
            let oembedStarted = false;
            const mobileGate = new Promise<void>((resolve) => { releaseMobile = resolve; });
            const mobileStarted = new Promise<void>((resolve) => { markMobileStarted = resolve; });
            const htmlGate = new Promise<void>((resolve) => { releaseHtml = resolve; });
            const htmlStarted = new Promise<void>((resolve) => { markHtmlStarted = resolve; });

            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.includes('api.bilibili.com/x/web-interface/view')) {
                    return new Response('Precondition Failed', { status: 412 });
                }
                if (url === 'https://m.bilibili.com/video/BV1p3Nc6pEoP') {
                    markMobileStarted?.();
                    await mobileGate;
                    return new Response('blocked', { status: 412 });
                }
                if (url.includes('vxbilibili.com/video/')) {
                    markHtmlStarted?.();
                    await htmlGate;
                    return new Response(
                        '<meta content="Fallback video" property=og:title>'
                        + '<meta content=https://i1.hdslb.com/video.jpg property=og:image>'
                        + '<meta content=2026-07-14T08:00:00+08:00 property=article:published_time>',
                        { status: 200 },
                    );
                }
                if (url.includes('vxbilibili.com/oembed/video')) {
                    oembedStarted = true;
                    return Response.json({
                        title: 'Fallback video',
                        author_name: 'Fallback creator',
                        author_url: 'https://space.bilibili.com/37093763',
                    });
                }
                throw new Error(`Unexpected request: ${url}`);
            };

            try {
                const responsePromise = bilibiliHandler.handle(
                    'https://www.bilibili.com/video/BV1p3Nc6pEoP/',
                    env,
                );
                await mobileStarted;
                const fallbackStartedBeforeMobileCompleted = await Promise.race([
                    htmlStarted.then(() => true),
                    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 25)),
                ]);
                releaseMobile?.();
                await htmlStarted;
                const startedBeforeHtmlCompleted = oembedStarted;
                releaseHtml?.();
                const response = await responsePromise;

                assert.equal(fallbackStartedBeforeMobileCompleted, true);
                assert.equal(startedBeforeHtmlCompleted, true);
                assert.equal(response.success, true);
                assert.equal(response.source, 'fallback');
                assert.equal(response.data?.authorName, 'Fallback creator');
                assert.equal(response.data?.timestamp, '2026-07-14T00:00:00.000Z');
            } finally {
                releaseMobile?.();
                releaseHtml?.();
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'Instagram media proxy streams images from trusted CDN hosts',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            globalThis.fetch = async (input) => {
                requested.push(String(input));
                return new Response('image-bytes', {
                    status: 200,
                    headers: {
                        'Content-Type': 'image/jpeg',
                        'Content-Length': '11',
                    },
                });
            };

            try {
                const imageUrl = 'https://scontent-atl3-1.cdninstagram.com/v/example.jpg';
                const response = await app.request(
                    '/proxy/instagram?url=' + encodeURIComponent(imageUrl),
                    {},
                    env,
                );

                assert.equal(response.status, 200);
                assert.equal(response.headers.get('Content-Type'), 'image/jpeg');
                assert.equal(response.headers.get('Cache-Control'), 'public, max-age=86400');
                assert.equal(await response.text(), 'image-bytes');
                assert.deepEqual(requested, [imageUrl]);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'Instagram media proxy rejects URLs outside trusted image hosts',
        run: async () => {
            const originalFetch = globalThis.fetch;
            let requests = 0;
            globalThis.fetch = async () => {
                requests += 1;
                return new Response('unexpected');
            };

            try {
                const response = await app.request(
                    '/proxy/instagram?url='
                        + encodeURIComponent('https://example.com/internal-target'),
                    {},
                    env,
                );

                assert.equal(response.status, 400);
                assert.deepEqual(await response.json(), {
                    error: 'Invalid Instagram image URL',
                });
                assert.equal(requests, 0);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'Instagram media proxy rejects redirects outside trusted image hosts',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            globalThis.fetch = async (input) => {
                requested.push(String(input));
                return new Response(null, {
                    status: 302,
                    headers: { Location: 'https://example.com/internal-target' },
                });
            };

            try {
                const response = await app.request(
                    '/proxy/instagram?url=' + encodeURIComponent(
                        'https://scontent-atl3-1.cdninstagram.com/v/example.jpg',
                    ),
                    {},
                    env,
                );

                assert.equal(response.status, 502);
                assert.deepEqual(await response.json(), {
                    error: 'Unsafe Instagram image redirect',
                });
                assert.equal(requested.length, 1);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'Instagram Reel request logs redact source URLs and shortcodes',
        run: () => {
            const upstreamUrl = 'https://kkinstagram.com/reel/PrivateShortcode/';
            const incoming = '<-- GET /video/instagram?url=' + encodeURIComponent(upstreamUrl);
            const outgoing = incoming.replace('<--', '-->') + ' 206 82ms';

            const redactedIncoming = redactInstagramVideoRelayRequestLog(incoming);
            const redactedOutgoing = redactInstagramVideoRelayRequestLog(outgoing);

            assert.equal(
                redactedIncoming,
                '<-- GET /video/instagram?url=%5BREDACTED%5D',
            );
            assert.equal(
                redactedOutgoing,
                '--> GET /video/instagram?url=%5BREDACTED%5D 206 82ms',
            );
            assert.equal(redactedIncoming.includes('PrivateShortcode'), false);
            assert.equal(redactedOutgoing.includes(upstreamUrl), false);
        },
    },
    {
        name: 'Instagram Reel video relay preserves playback and emits privacy-safe telemetry',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const originalInfo = console.info;
            const upstreamUrl = 'https://d.rapidcdn.app/v2?token=private';
            let forwardedRange: string | null = null;
            const telemetry: Array<[string, Record<string, unknown>]> = [];
            globalThis.fetch = async (input, init) => {
                assert.equal(String(input), upstreamUrl);
                forwardedRange = new Headers(init?.headers).get('Range');
                return new Response('video-chunk', {
                    status: 206,
                    headers: {
                        'Content-Type': 'application/octet-stream',
                        'Content-Length': '11',
                        'Content-Range': 'bytes 0-10/4044060',
                    },
                });
            };
            console.info = (event, fields) => {
                telemetry.push([String(event), fields as Record<string, unknown>]);
            };

            try {
                const response = await app.request(
                    '/video/instagram?url=' + encodeURIComponent(upstreamUrl),
                    {
                        headers: { Range: 'bytes=0-10' },
                    },
                    env,
                );

                assert.equal(forwardedRange, 'bytes=0-10');
                assert.equal(response.status, 206);
                assert.equal(response.headers.get('Content-Type'), 'video/mp4');
                assert.equal(response.headers.get('Accept-Ranges'), 'bytes');
                assert.equal(response.headers.get('Content-Range'), 'bytes 0-10/4044060');
                assert.equal(response.headers.get('Content-Length'), '11');
                assert.equal(
                    response.headers.get('Content-Disposition'),
                    'inline; filename="instagram-video.mp4"',
                );
                const requestId = response.headers.get('X-FixEmbed-Request-ID');
                assert.match(requestId || '', /^[0-9a-f-]{36}$/);
                assert.equal(await response.text(), 'video-chunk');
                assert.deepEqual(telemetry, [[
                    'instagram_video_relay',
                    {
                        requestId,
                        provider: 'snapsave',
                        outcome: 'stream_started',
                        requestedRange: true,
                        upstreamStatus: 206,
                        upstreamMediaType: 'other',
                        hasContentRange: true,
                        contentLength: 11,
                        upstreamResponseMs: telemetry[0]?.[1].upstreamResponseMs,
                    },
                ]]);
                assert.equal(typeof telemetry[0]?.[1].upstreamResponseMs, 'number');
                assert.equal(JSON.stringify(telemetry).includes('private'), false);
                assert.equal(JSON.stringify(telemetry).includes(upstreamUrl), false);
            } finally {
                globalThis.fetch = originalFetch;
                console.info = originalInfo;
            }
        },
    },
    {
        name: 'Instagram Reel video relay logs provider degradation without exposing the URL',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const originalWarn = console.warn;
            const upstreamUrl = 'https://vxinstagram.com/offload/PrivateShortcode/0.mp4';
            const telemetry: Array<[string, Record<string, unknown>]> = [];
            globalThis.fetch = async () => new Response('unavailable', {
                status: 503,
                headers: { 'Content-Length': '11' },
            });
            console.warn = (event, fields) => {
                telemetry.push([String(event), fields as Record<string, unknown>]);
            };

            try {
                const response = await app.request(
                    '/video/instagram?url=' + encodeURIComponent(upstreamUrl),
                    {},
                    env,
                );

                assert.equal(response.status, 302);
                const requestId = response.headers.get('X-FixEmbed-Request-ID');
                assert.match(requestId || '', /^[0-9a-f-]{36}$/);
                assert.deepEqual(telemetry, [[
                    'instagram_video_relay',
                    {
                        requestId,
                        provider: 'vxinstagram',
                        outcome: 'redirected',
                        requestedRange: false,
                        upstreamStatus: 503,
                        upstreamMediaType: 'other',
                        hasContentRange: false,
                        contentLength: 11,
                        upstreamResponseMs: telemetry[0]?.[1].upstreamResponseMs,
                        failureStage: 'upstream_response',
                    },
                ]]);
                assert.equal(typeof telemetry[0]?.[1].upstreamResponseMs, 'number');
                assert.equal(JSON.stringify(telemetry).includes('PrivateShortcode'), false);
                assert.equal(JSON.stringify(telemetry).includes(upstreamUrl), false);
            } finally {
                globalThis.fetch = originalFetch;
                console.warn = originalWarn;
            }
        },
    },
    {
        name: 'Instagram Reel video relay rejects non-video upstream bodies',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const originalWarn = console.warn;
            const upstreamUrl = 'https://kkinstagram.com/reel/HtmlInsteadOfVideo/';
            const telemetry: Array<[string, Record<string, unknown>]> = [];
            globalThis.fetch = async () => new Response('<html>not a video</html>', {
                status: 200,
                headers: { 'Content-Type': 'text/html; charset=utf-8' },
            });
            console.warn = (event, fields) => {
                telemetry.push([String(event), fields as Record<string, unknown>]);
            };

            try {
                const response = await app.request(
                    '/video/instagram?url=' + encodeURIComponent(upstreamUrl),
                    {},
                    env,
                );

                assert.equal(response.status, 302);
                assert.equal(response.headers.get('Location'), upstreamUrl);
                assert.equal(telemetry[0]?.[0], 'instagram_video_relay');
                assert.equal(telemetry[0]?.[1].upstreamMediaType, 'other');
                assert.equal(telemetry[0]?.[1].failureStage, 'upstream_media_type');
                assert.equal(JSON.stringify(telemetry).includes('HtmlInsteadOfVideo'), false);
            } finally {
                globalThis.fetch = originalFetch;
                console.warn = originalWarn;
            }
        },
    },
    {
        name: 'Instagram Reel video relay falls back to the KKInstagram CDN file, not its landing page',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const originalWarn = console.warn;
            const upstreamUrl = 'https://kkinstagram.com/reel/CdnRefusedWorker/';
            const cdnUrl = 'https://instagram.fcpq7-1.fna.fbcdn.net/o1/v/t2/f2/m86/video.mp4?oh=sig';
            const redirectModes: Array<RequestRedirect | undefined> = [];
            globalThis.fetch = async (input, init) => {
                assert.equal(String(input), upstreamUrl);
                redirectModes.push(init?.redirect);
                if (init?.redirect === 'manual') {
                    assert.match(new Headers(init.headers).get('User-Agent') || '', /Discordbot/);
                    return new Response(null, { status: 302, headers: { Location: cdnUrl } });
                }
                // Followed redirect: Instagram's CDN refuses the Worker.
                return new Response('Forbidden', { status: 403, headers: { 'Content-Type': 'text/plain' } });
            };
            console.warn = () => {};

            try {
                const response = await app.request(
                    '/video/instagram?url=' + encodeURIComponent(upstreamUrl),
                    {},
                    env,
                );

                assert.equal(response.status, 302);
                assert.equal(response.headers.get('Location'), cdnUrl);
                assert.deepEqual(redirectModes, [undefined, 'manual']);
            } finally {
                globalThis.fetch = originalFetch;
                console.warn = originalWarn;
            }
        },
    },
    {
        name: 'Instagram Reel video relay keeps the source redirect when KKInstagram leaves the CDN',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const originalWarn = console.warn;
            const upstreamUrl = 'https://kkinstagram.com/reel/LandingOnly/';
            globalThis.fetch = async (_input, init) => init?.redirect === 'manual'
                ? new Response(null, { status: 301, headers: { Location: 'http://kkclip.com/open/ig/1/LandingOnly' } })
                : new Response('Forbidden', { status: 403 });
            console.warn = () => {};

            try {
                const response = await app.request(
                    '/video/instagram?url=' + encodeURIComponent(upstreamUrl),
                    {},
                    env,
                );

                assert.equal(response.status, 302);
                assert.equal(response.headers.get('Location'), upstreamUrl);
            } finally {
                globalThis.fetch = originalFetch;
                console.warn = originalWarn;
            }
        },
    },
    {
        name: 'Instagram Reel video relay correlates upstream fetch failures',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const originalWarn = console.warn;
            const upstreamUrl = 'https://kkinstagram.com/reel/AnotherPrivateShortcode/';
            const telemetry: Array<[string, Record<string, unknown>]> = [];
            globalThis.fetch = async () => {
                throw new DOMException('timed out', 'TimeoutError');
            };
            console.warn = (event, fields) => {
                telemetry.push([String(event), fields as Record<string, unknown>]);
            };

            try {
                const response = await app.request(
                    '/video/instagram?url=' + encodeURIComponent(upstreamUrl),
                    { headers: { Range: 'bytes=0-' } },
                    env,
                );

                assert.equal(response.status, 302);
                const requestId = response.headers.get('X-FixEmbed-Request-ID');
                assert.match(requestId || '', /^[0-9a-f-]{36}$/);
                assert.deepEqual(telemetry, [[
                    'instagram_video_relay',
                    {
                        requestId,
                        provider: 'kkinstagram',
                        outcome: 'redirected',
                        requestedRange: true,
                        upstreamStatus: null,
                        upstreamMediaType: 'unknown',
                        hasContentRange: false,
                        contentLength: null,
                        upstreamResponseMs: telemetry[0]?.[1].upstreamResponseMs,
                        failureStage: 'upstream_fetch',
                        errorType: 'TimeoutError',
                    },
                ]]);
                assert.equal(typeof telemetry[0]?.[1].upstreamResponseMs, 'number');
                assert.equal(JSON.stringify(telemetry).includes('AnotherPrivateShortcode'), false);
                assert.equal(JSON.stringify(telemetry).includes(upstreamUrl), false);
            } finally {
                globalThis.fetch = originalFetch;
                console.warn = originalWarn;
            }
        },
    },
    {
        name: 'Bilibili media proxy rejects URLs outside trusted video hosts',
        run: async () => {
            const response = await app.request(
                '/proxy/bilibili?url=' + encodeURIComponent('https://example.com/internal-target'),
                {},
                env,
            );

            assert.equal(response.status, 400);
            assert.deepEqual(await response.json(), { error: 'Invalid Bilibili video URL' });
        },
    },
    {
        name: 'Bilibili media proxy rejects redirects outside trusted video hosts',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            globalThis.fetch = async (input) => {
                requested.push(String(input));
                return new Response(null, {
                    status: 302,
                    headers: { Location: 'https://example.com/internal-target' },
                });
            };

            try {
                const response = await app.request(
                    '/proxy/bilibili?url=' + encodeURIComponent(
                        'https://media.vxbilibili.com/video/BV1p3Nc6pEoP/1',
                    ),
                    {},
                    env,
                );

                assert.equal(response.status, 502);
                assert.deepEqual(await response.json(), { error: 'Unsafe Bilibili video redirect' });
                assert.equal(requested.length, 1);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'Pixiv media proxy rejects URLs outside trusted image hosts',
        run: async () => {
            const originalFetch = globalThis.fetch;
            let requests = 0;
            globalThis.fetch = async () => {
                requests += 1;
                return new Response('unexpected');
            };
            try {
                const response = await app.request(
                    '/proxy/pixiv?url=' + encodeURIComponent('https://example.com/internal-target'),
                    {},
                    env,
                );
                assert.equal(response.status, 400);
                assert.deepEqual(await response.json(), { error: 'Invalid Pixiv image URL' });
                assert.equal(requests, 0);
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'Pixiv media proxy rejects redirects outside trusted image hosts',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            globalThis.fetch = async (input) => {
                requested.push(String(input));
                return new Response(null, {
                    status: 302,
                    headers: { Location: 'https://example.com/internal-target' },
                });
            };
            try {
                const response = await app.request(
                    '/proxy/pixiv?url=' + encodeURIComponent(
                        'https://embed.pixiv.net/decorate.php?illust_id=789',
                    ),
                    {},
                    env,
                );
                assert.equal(response.status, 502);
                assert.deepEqual(await response.json(), { error: 'Unsafe Pixiv image redirect' });
                assert.equal(requested.length, 1);
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'production app does not expose internal platform diagnostics',
        run: async () => {
            const originalFetch = globalThis.fetch;
            let requests = 0;
            globalThis.fetch = async () => {
                requests += 1;
                return new Response('unexpected');
            };
            try {
                for (const platform of ['instagram', 'pixiv', 'youtube', 'bilibili']) {
                    const response = await app.request(`/debug/${platform}`, {}, env);
                    assert.equal(response.status, 404);
                }
                assert.equal(requests, 0);
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'redditHandler resolves Reddit share links before fetching metadata',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const shareUrl = 'https://www.reddit.com/r/capybara/s/XQjKj3quL6';
            const canonicalUrl = 'https://www.reddit.com/r/capybara/comments/abc123/capybara_post/';
            const requested: string[] = [];
            globalThis.fetch = async (input) => {
                const url = String(input);
                requested.push(url);
                if (url === shareUrl) {
                    return new Response(null, {
                        status: 302,
                        headers: { Location: canonicalUrl },
                    });
                }
                if (url.includes('/comments/abc123.json')) {
                    return new Response(JSON.stringify([{
                        data: { children: [{ data: {
                            title: 'Capybara post',
                            selftext: '',
                            author: 'capybara_friend',
                            subreddit: 'capybara',
                            url: canonicalUrl,
                            permalink: '/r/capybara/comments/abc123/capybara_post/',
                            thumbnail: 'self',
                            is_video: false,
                            created_utc: 1_783_987_200,
                            score: 42,
                            num_comments: 7,
                        } }] },
                    }]));
                }
                if (url.includes('/about.json')) {
                    return new Response(JSON.stringify({ data: {} }));
                }
                throw new Error(`Unexpected request: ${url}`);
            };

            try {
                const response = await redditHandler.handle(shareUrl, env);

                assert.equal(response.success, true);
                assert.equal(response.data?.url, `https://reddit.com/r/capybara/comments/abc123/capybara_post/`);
                assert.equal(requested[0], shareUrl);
                assert.match(requested[1], /comments\/abc123\.json/);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'redditHandler rejects share redirects outside Reddit',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const shareUrl = 'https://www.reddit.com/r/capybara/s/XQjKj3quL6';
            globalThis.fetch = async () => new Response(null, {
                status: 302,
                headers: { Location: 'https://example.com/internal-target' },
            });

            try {
                const response = await redditHandler.handle(shareUrl, env);

                assert.equal(response.success, false);
                assert.equal(response.error, 'Invalid Reddit share redirect');
                assert.equal(response.redirect, shareUrl);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'redditHandler recovers from blocked JSON API with Reddit oEmbed',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const canonicalUrl = 'https://www.reddit.com/r/capybara/comments/abc123/capybara_post/';
            const requested: string[] = [];
            globalThis.fetch = async (input) => {
                const url = String(input);
                requested.push(url);
                if (url.includes('/comments/abc123.json')) {
                    return new Response('Forbidden', { status: 403 });
                }
                if (url.includes('/oembed?')) {
                    return new Response(JSON.stringify({
                        title: 'Capybara post',
                        author_name: 'capybara_friend',
                    }));
                }
                throw new Error(`Unexpected request: ${url}`);
            };

            try {
                const response = await redditHandler.handle(canonicalUrl, env);

                assert.equal(response.success, true);
                assert.equal(response.data?.title, 'r/capybara • Capybara post');
                assert.equal(response.data?.authorName, 'u/capybara_friend');
                assert.match(response.data?.authorAvatar || '', /redditstatic\.com/);
                assert.equal(requested.some((url) => url.includes('/oembed?')), true);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'YouTube community posts preserve long text for Components V2',
        run: () => {
            const longText = 'Community update '.repeat(90).trim();
            const renderer = {
                contents: {
                    backstagePostRenderer: {
                        contentText: { runs: [{ text: longText }] },
                    },
                },
            };
            const html = [
                `<script>var ytInitialData = ${JSON.stringify(renderer)};</script>`,
                '<script type="application/ld+json">{"datePublished":"2026-06-19T16:00:00-07:00"}</script>',
            ].join('');

            const data = parseYouTubeCommunityPostHtml(
                html,
                'https://www.youtube.com/post/UgkxLongPost',
            );

            assert.equal(data?.description, longText);
            assert.equal(data?.timestamp, '2026-06-19T23:00:00.000Z');
        },
    },
    {
        name: 'YouTube community posts preserve every carousel image in source order',
        run: () => {
            const renderer = {
                contents: {
                    backstagePostRenderer: {
                        contentText: { runs: [{ text: 'Two-image community update' }] },
                        backstageAttachment: {
                            postMultiImageRenderer: {
                                images: [
                                    {
                                        backstageImageRenderer: {
                                            image: {
                                                thumbnails: [
                                                    { url: 'https://yt3.example/first-small.jpg', width: 320, height: 180 },
                                                    { url: 'https://yt3.example/first-full.jpg', width: 1280, height: 720 },
                                                ],
                                            },
                                        },
                                    },
                                    {
                                        backstageImageRenderer: {
                                            image: {
                                                thumbnails: [
                                                    { url: 'https://yt3.example/second-small.jpg', width: 180, height: 320 },
                                                    { url: 'https://yt3.example/second-full.jpg', width: 720, height: 1280 },
                                                ],
                                            },
                                        },
                                    },
                                ],
                            },
                        },
                    },
                },
            };
            const html = `<script>var ytInitialData = ${JSON.stringify(renderer)};</script>`;

            const data = parseYouTubeCommunityPostHtml(
                html,
                'https://www.youtube.com/post/UgkxTwoImages',
            );

            assert.deepEqual(data?.images, [
                'https://yt3.example/first-full.jpg',
                'https://yt3.example/second-full.jpg',
            ]);
            assert.equal(data?.image, 'https://yt3.example/first-full.jpg');
        },
    },
    {
        name: 'pixivHandler uses the FixEmbed relay when official Worker requests are blocked',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            let relayRequestHeaders: Headers | undefined;
            globalThis.fetch = async (input, init) => {
                const requestedUrl = String(input);
                requested.push(requestedUrl);
                if (requestedUrl.includes('pixiv.net/ajax/illust/')
                    || requestedUrl.startsWith('https://embed.pixiv.net/oembed.php?')) {
                    return new Response('blocked', { status: 403 });
                }
                if (requestedUrl === 'https://relay.fixembed.test/pixiv/456') {
                    relayRequestHeaders = new Headers(init?.headers);
                    return signedRelayResponse({
                        version: 1,
                        id: '456',
                        title: 'Relay Art',
                        description: 'Recovered directly by FixEmbed.',
                        authorName: 'Artist Name',
                        authorHandle: 'artist_handle',
                        authorId: '42',
                        authorAvatar: 'https://i.pximg.net/avatar_170.jpg',
                        timestamp: '2026-07-13T00:00:00.000Z',
                        stats: { comments: 12, likes: 345, views: 6789, bookmarks: 234 },
                        images: [
                            'https://i.pximg.net/page-1.jpg',
                            'https://i.pximg.net/page-2.jpg',
                        ],
                    }, 'test-relay-secret-32-bytes-minimum');
                }
                return new Response('unexpected', { status: 500 });
            };
            try {
                const response = await pixivHandler.handle(
                    'https://www.pixiv.net/artworks/456',
                    {
                        ...env,
                        PIXIV_RELAY_URL: 'https://relay.fixembed.test',
                        PIXIV_RELAY_SECRET: 'test-relay-secret-32-bytes-minimum',
                    },
                );
                assert.equal(response.success, true);
                assert.equal(response.source, 'first-party');
                assert.equal(response.data?.title, 'Relay Art');
                assert.equal(response.data?.authorName, 'Artist Name');
                assert.equal(response.data?.authorHandle, '@artist_handle');
                assert.equal(response.data?.authorUrl, 'https://www.pixiv.net/en/users/42');
                assert.equal(
                    response.data?.authorAvatar,
                    'https://fixembed.app/proxy/pixiv?url=https%3A%2F%2Fi.pximg.net%2Favatar_170.jpg',
                );
                assert.deepEqual(response.data?.images, [
                    'https://fixembed.app/proxy/pixiv?url=https%3A%2F%2Fi.pximg.net%2Fpage-1.jpg',
                    'https://fixembed.app/proxy/pixiv?url=https%3A%2F%2Fi.pximg.net%2Fpage-2.jpg',
                ]);
                assert.equal(response.data?.timestamp, '2026-07-13T00:00:00.000Z');
                assert.equal(response.data?.stats, '💬 12 ❤️ 345 👁️ 6.8K 🔖 234');
                assert.equal(
                    requested.includes('https://relay.fixembed.test/pixiv/456'),
                    true,
                );
                assert.match(
                    relayRequestHeaders?.get('X-FixEmbed-Timestamp') || '',
                    /^\d{10}$/,
                );
                assert.match(
                    relayRequestHeaders?.get('X-FixEmbed-Authorization') || '',
                    /^v1=[0-9a-f]{64}$/,
                );
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'pixivHandler rejects relay payloads with mismatched identity or untrusted media',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                const requestedUrl = String(input);
                if (requestedUrl.includes('pixiv.net/ajax/illust/')
                    || requestedUrl.startsWith('https://embed.pixiv.net/oembed.php?')
                    || requestedUrl.includes('phixiv.net/')) {
                    return new Response('blocked', { status: 403 });
                }
                if (requestedUrl === 'https://relay.fixembed.test/pixiv/456') {
                    return signedRelayResponse({
                        version: 1,
                        id: '999',
                        title: 'Impostor',
                        authorName: 'Impostor',
                        authorId: '42',
                        authorAvatar: 'https://evil.example/avatar.jpg',
                        images: ['https://evil.example/image.jpg'],
                    }, 'test-relay-secret-32-bytes-minimum');
                }
                return new Response('blocked', { status: 403 });
            };
            try {
                const response = await pixivHandler.handle(
                    'https://www.pixiv.net/artworks/456',
                    {
                        ...env,
                        PIXIV_RELAY_URL: 'https://relay.fixembed.test',
                        PIXIV_RELAY_SECRET: 'test-relay-secret-32-bytes-minimum',
                    },
                );
                assert.equal(response.data?.title, 'Pixiv Artwork');
                assert.equal(response.data?.authorName, undefined);
                assert.equal(response.data?.authorAvatar, undefined);
                assert.equal(response.data?.image, undefined);
                assert.equal(response.data?.images, undefined);
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'pixivHandler omits blank relay author handles',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                const requestedUrl = String(input);
                if (requestedUrl.includes('pixiv.net/ajax/illust/')
                    || requestedUrl.startsWith('https://embed.pixiv.net/oembed.php?')) {
                    return new Response('blocked', { status: 403 });
                }
                if (requestedUrl === 'https://relay.fixembed.test/pixiv/456') {
                    return signedRelayResponse({
                        version: 1,
                        id: '456',
                        title: 'Relay Art',
                        authorName: 'Artist Name',
                        authorHandle: '   ',
                        authorId: '42',
                        authorAvatar: 'https://i.pximg.net/avatar_170.jpg',
                        images: ['https://i.pximg.net/page-1.jpg'],
                    }, 'test-relay-secret-32-bytes-minimum');
                }
                return new Response('blocked', { status: 403 });
            };
            try {
                const response = await pixivHandler.handle(
                    'https://www.pixiv.net/artworks/456',
                    {
                        ...env,
                        PIXIV_RELAY_URL: 'https://relay.fixembed.test',
                        PIXIV_RELAY_SECRET: 'test-relay-secret-32-bytes-minimum',
                    },
                );
                assert.equal(response.success, true);
                assert.equal(response.data?.authorHandle, undefined);
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'pixivHandler preserves creator identity in Phixiv fallback cards',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            globalThis.fetch = async (input, init) => {
                const requestedUrl = String(input);
                requested.push(requestedUrl);
                if (requestedUrl.includes('pixiv.net/ajax/illust/')) {
                    return new Response('blocked', { status: 403 });
                }
                if (requestedUrl.startsWith('https://embed.pixiv.net/oembed.php?')) {
                    return Response.json({
                        version: '1.0',
                        type: 'rich',
                        title: 'Pixiv Artwork',
                        thumbnail_url: 'https://embed.pixiv.net/decorate.php?illust_id=456',
                    });
                }
                if (requestedUrl.includes('/api/v1/statuses/6674477088768')) {
                    assert.equal(init?.redirect, 'manual');
                    return Response.json({
                        id: '456',
                        created_at: '2026-07-13T00:00:00.000Z',
                        account: {
                            id: '42',
                            display_name: 'Artist Name',
                            avatar: 'https://www.phixiv.net/i/user-profile/avatar_50.png',
                        },
                    });
                }
                assert.equal(init?.redirect, 'manual');
                return new Response(`
                    <meta property="og:title" content="Fallback Art by (@artist)">
                    <meta property="og:image" content="https://www.phixiv.net/i/fallback.jpg?mdate=1783900800">
                    <meta property="og:description" content="Fallback &amp;#44; caption">
                    <link rel="alternate" type="application/activity+json"
                        href="https://www.phixiv.net/users/42/statuses/6674477088768">
                `, { status: 200, headers: { 'Content-Type': 'text/html' } });
            };
            try {
                const response = await pixivHandler.handle('https://www.pixiv.net/artworks/456', env);
                assert.equal(response.source, 'fallback');
                assert.equal(response.data?.authorName, 'Artist Name');
                assert.equal(response.data?.authorHandle, undefined);
                assert.equal(response.data?.authorUrl, 'https://www.pixiv.net/en/users/42');
                assert.equal(
                    response.data?.authorAvatar,
                    'https://fixembed.app/proxy/pixiv?url=https%3A%2F%2Fwww.phixiv.net%2Fi%2Fuser-profile%2Favatar_170.png',
                );
                assert.equal(
                    response.data?.image,
                    'https://fixembed.app/proxy/pixiv?url=https%3A%2F%2Fwww.phixiv.net%2Fi%2Ffallback.jpg%3Fmdate%3D1783900800',
                );
                assert.equal(response.data?.description, 'Fallback , caption');
                assert.equal(response.data?.timestamp, '2026-07-13T00:00:00.000Z');
                assert.equal(
                    requested.some(url => url.includes('/api/v1/statuses/6674477088768')),
                    true,
                );
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'pixivHandler recovers a complete card when Phixiv HTML is blocked',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            globalThis.fetch = async (input) => {
                const requestedUrl = String(input);
                requested.push(requestedUrl);
                if (requestedUrl.includes('pixiv.net/ajax/illust/')) {
                    return new Response('blocked', { status: 403 });
                }
                if (requestedUrl.startsWith('https://embed.pixiv.net/oembed.php?')) {
                    return new Response('blocked', { status: 403 });
                }
                if (requestedUrl.startsWith('https://www.phixiv.net/api/v1/statuses/')) {
                    return new Response('blocked', { status: 403 });
                }
                if (requestedUrl.startsWith('https://phixiv.net/api/v1/statuses/29884416')) {
                    return Response.json({
                        id: '456',
                        created_at: '2026-07-13T00:00:00.000Z',
                        content: [
                            '<strong><a href="https://www.pixiv.net/en/artworks/456">Activity Art</a></strong>',
                            'by <a href="https://www.pixiv.net/users/42">Artist Name</a>',
                            'Recovered caption',
                        ].join('<br />'),
                        account: {
                            id: '42',
                            display_name: 'Artist Name',
                            avatar_static: 'https://www.phixiv.net/i/user-profile/avatar_50.png',
                        },
                        media_attachments: [{
                            type: 'image',
                            url: 'https://www.phixiv.net/i/activity-image.jpg',
                            preview_url: 'https://www.phixiv.net/i/activity-preview.jpg',
                        }],
                    });
                }
                return new Response('blocked', { status: 403 });
            };
            try {
                const response = await pixivHandler.handle('https://www.pixiv.net/artworks/456', env);
                assert.equal(response.source, 'fallback');
                assert.equal(response.data?.title, 'Activity Art');
                assert.equal(response.data?.description, 'Recovered caption');
                assert.equal(response.data?.authorName, 'Artist Name');
                assert.equal(response.data?.authorUrl, 'https://www.pixiv.net/en/users/42');
                assert.equal(
                    response.data?.authorAvatar,
                    'https://fixembed.app/proxy/pixiv?url=https%3A%2F%2Fwww.phixiv.net%2Fi%2Fuser-profile%2Favatar_170.png',
                );
                assert.equal(
                    response.data?.image,
                    'https://fixembed.app/proxy/pixiv?url=https%3A%2F%2Fwww.phixiv.net%2Fi%2Factivity-image.jpg',
                );
                assert.equal(response.data?.timestamp, '2026-07-13T00:00:00.000Z');
                assert.equal(
                    requested.some(url => url.startsWith('https://phixiv.net/api/v1/statuses/29884416')),
                    true,
                );
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'pixivHandler rejects mismatched Phixiv creator identity',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                const requestedUrl = String(input);
                if (requestedUrl.includes('pixiv.net/ajax/illust/')) {
                    return new Response('blocked', { status: 403 });
                }
                if (requestedUrl.startsWith('https://embed.pixiv.net/oembed.php?')) {
                    return new Response('blocked', { status: 403 });
                }
                if (requestedUrl.includes('/api/v1/statuses/123456789')) {
                    return Response.json({
                        id: 'different-artwork',
                        account: {
                            id: '42',
                            display_name: 'Impostor',
                            avatar: 'https://www.phixiv.net/i/user-profile/impostor_50.png',
                        },
                    });
                }
                return new Response(`
                    <meta property="og:title" content="Fallback Art by (@artist)">
                    <meta property="og:image" content="https://www.phixiv.net/i/fallback.jpg">
                    <link rel="alternate" type="application/activity+json"
                        href="https://www.phixiv.net/users/42/statuses/123456789">
                `, { status: 200, headers: { 'Content-Type': 'text/html' } });
            };
            try {
                const response = await pixivHandler.handle('https://www.pixiv.net/artworks/456', env);
                assert.equal(response.source, 'fallback');
                assert.equal(response.data?.authorName, 'artist');
                assert.equal(response.data?.authorUrl, undefined);
                assert.equal(response.data?.authorAvatar, undefined);
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'parseAtprotoPostUrl accepts AT Protocol app post links and validates them strictly',
        run: () => {
            const accepted: Array<[string, { origin: string; actor: string; rkey: string }]> = [
                [
                    'https://wsocial.eu/profile/wsocial.eu/post/3mzy5hts2g22i',
                    { origin: 'https://wsocial.eu', actor: 'wsocial.eu', rkey: '3mzy5hts2g22i' },
                ],
                [
                    'https://www.wsocial.eu/public/profile/wsocial.eu/post/3mzy5hts2g22i?ref_src=embed',
                    { origin: 'https://www.wsocial.eu', actor: 'wsocial.eu', rkey: '3mzy5hts2g22i' },
                ],
                [
                    'https://mu.social/profile/ElenaRossini.com/post/3mzfkhszhlc2l#reply',
                    { origin: 'https://mu.social', actor: 'elenarossini.com', rkey: '3mzfkhszhlc2l' },
                ],
                [
                    'https://mu.social/profile/did:plc:vggsjzvhakoa7l2m2mguqv4w/post/3mzfkhszhlc2l',
                    { origin: 'https://mu.social', actor: 'did:plc:vggsjzvhakoa7l2m2mguqv4w', rkey: '3mzfkhszhlc2l' },
                ],
                [
                    'https://mu.social/profile/did%3Aplc%3Avggsjzvhakoa7l2m2mguqv4w/post/3mzfkhszhlc2l/',
                    { origin: 'https://mu.social', actor: 'did:plc:vggsjzvhakoa7l2m2mguqv4w', rkey: '3mzfkhszhlc2l' },
                ],
                [
                    'https://app.example-social.net/profile/did:web:alice.example-social.net/post/3mzfkhszhlc2l',
                    {
                        origin: 'https://app.example-social.net',
                        actor: 'did:web:alice.example-social.net',
                        rkey: '3mzfkhszhlc2l',
                    },
                ],
            ];
            for (const [url, expected] of accepted) {
                assert.deepEqual(parseAtprotoPostUrl(url), expected, url);
                assert.equal(findHandler(url)?.name, 'bluesky', url);
            }

            // bsky.app keeps its own fast path rather than the verified generic one.
            assert.equal(parseAtprotoPostUrl('https://bsky.app/profile/bsky.app/post/3mzy5hts2g22i'), null);
            assert.equal(findHandler('https://bsky.app/profile/bsky.app/post/3mzy5hts2g22i')?.name, 'bluesky');

            const rejected = [
                // Not a public HTTPS host.
                'http://wsocial.eu/profile/wsocial.eu/post/3mzy5hts2g22i',
                'https://wsocial.eu:8443/profile/wsocial.eu/post/3mzy5hts2g22i',
                'https://user@wsocial.eu/profile/wsocial.eu/post/3mzy5hts2g22i',
                'https://203.0.113.9/profile/wsocial.eu/post/3mzy5hts2g22i',
                'https://localhost/profile/wsocial.eu/post/3mzy5hts2g22i',
                'https://intranet/profile/wsocial.eu/post/3mzy5hts2g22i',
                // Big non-AT Protocol sites are skipped without a lookup.
                'https://github.com/profile/alice.dev/post/3mzy5hts2g22i',
                'https://m.facebook.com/profile/alice.dev/post/3mzy5hts2g22i',
                'https://www.youtube.com/profile/alice.dev/post/3mzy5hts2g22i',
                // Bad handles.
                'https://mu.social/profile/alice/post/3mzfkhszhlc2l',
                'https://mu.social/profile/bad_handle.com/post/3mzfkhszhlc2l',
                'https://mu.social/profile/alice..com/post/3mzfkhszhlc2l',
                'https://mu.social/profile/-alice.com/post/3mzfkhszhlc2l',
                'https://mu.social/profile/alice.local/post/3mzfkhszhlc2l',
                'https://mu.social/profile/alice.com%2Fx/post/3mzfkhszhlc2l',
                // Bad DIDs.
                'https://mu.social/profile/did:plc:short/post/3mzfkhszhlc2l',
                'https://mu.social/profile/did:plc:VGGSJZVHAKOA7L2M2MGUQV4W/post/3mzfkhszhlc2l',
                'https://mu.social/profile/did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK/post/3mzfkhszhlc2l',
                'https://mu.social/profile/did:web:localhost%3A8080/post/3mzfkhszhlc2l',
                // Bad rkeys: not TIDs.
                'https://mu.social/profile/alice.com/post/abc123',
                'https://mu.social/profile/alice.com/post/3MZFKHSZHLC2L',
                'https://mu.social/profile/alice.com/post/kmzfkhszhlc2l',
                'https://mu.social/profile/alice.com/post/3mzfkhszhlc2la',
                'https://mu.social/profile/alice.com/post/3mzfkhszhlc21',
                // Other path shapes.
                'https://mu.social/profile/alice.com/post/3mzfkhszhlc2l/likes',
                'https://mu.social/profile/alice.com',
                'https://mu.social/users/alice.com/post/3mzfkhszhlc2l',
            ];
            for (const url of rejected) {
                assert.equal(parseAtprotoPostUrl(url), null, url);
                assert.notEqual(findHandler(url)?.name, 'bluesky', url);
            }
        },
    },
    {
        name: 'blueskyHandler keeps the bsky.app fast path without extra checks',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requests: string[] = [];
            globalThis.fetch = async (input) => {
                const url = String(input);
                requests.push(url);
                if (url.includes('resolveHandle')) return Response.json({ did: 'did:plc:creator' });
                return Response.json({ thread: { post: {
                    uri: 'at://did:plc:creator/app.bsky.feed.post/abc123',
                    author: { did: 'did:plc:creator', handle: 'creator.bsky.social' },
                    record: { text: 'Loose rkeys still work on bsky.app.', createdAt: '2026-11-10T12:00:00.000Z' },
                } } });
            };
            try {
                const response = await blueskyHandler.handle(
                    'https://bsky.app/profile/creator.bsky.social/post/abc123',
                    env,
                );
                assert.equal(response.success, true);
                assert.equal(response.data?.url, 'https://bsky.app/profile/creator.bsky.social/post/abc123');
                assert.equal(response.data?.siteName, 'FixEmbed • 🦋 Bluesky');
                assert.deepEqual(requests, [
                    'https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=creator.bsky.social',
                    'https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?uri='
                        + encodeURIComponent('at://did:plc:creator/app.bsky.feed.post/abc123'),
                ]);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'blueskyHandler renders verified wsocial.eu and mu.social posts on their own host',
        run: async () => {
            clearAtprotoCaches();
            const originalFetch = globalThis.fetch;
            const requests: string[] = [];
            const posts: Record<string, { did: string; handle: string; name: string; text: string }> = {
                'at://did:plc:e3bwgswz6lniwjadqqfno3c4/app.bsky.feed.post/3mzy5hts2g22i': {
                    did: 'did:plc:e3bwgswz6lniwjadqqfno3c4',
                    handle: 'wsocial.eu',
                    name: 'W Social',
                    text: 'European tech journalism meets European social media.',
                },
                'at://did:plc:vggsjzvhakoa7l2m2mguqv4w/app.bsky.feed.post/3mzfkhszhlc2l': {
                    did: 'did:plc:vggsjzvhakoa7l2m2mguqv4w',
                    handle: 'elenarossini.com',
                    name: 'Elena Rossini',
                    text: 'November 3 aka the last day the little companion will show up.',
                },
            };
            globalThis.fetch = async (input) => {
                const url = new URL(String(input));
                requests.push(url.toString());
                if (url.pathname.endsWith('/com.atproto.identity.resolveHandle')) {
                    return url.searchParams.get('handle') === 'wsocial.eu'
                        ? Response.json({ did: 'did:plc:e3bwgswz6lniwjadqqfno3c4' })
                        : Response.json({ error: 'InvalidRequest' }, { status: 400 });
                }
                const uri = url.searchParams.get('uri') || '';
                const post = posts[uri];
                if (!post) return Response.json({ error: 'NotFound' }, { status: 400 });
                return Response.json({ thread: { post: {
                    uri,
                    author: { did: post.did, handle: post.handle, displayName: post.name },
                    record: { text: post.text, createdAt: '2026-11-10T12:00:00.000Z' },
                    likeCount: 3,
                } } });
            };

            try {
                const cases: Array<[string, string, string, number]> = [
                    [
                        'https://wsocial.eu/profile/wsocial.eu/post/3mzy5hts2g22i',
                        'https://wsocial.eu/profile/wsocial.eu/post/3mzy5hts2g22i',
                        'European tech journalism meets European social media.',
                        2,
                    ],
                    [
                        'https://www.wsocial.eu/public/profile/wsocial.eu/post/3mzy5hts2g22i',
                        'https://www.wsocial.eu/profile/wsocial.eu/post/3mzy5hts2g22i',
                        'European tech journalism meets European social media.',
                        0,
                    ],
                    [
                        // DID form: no handle resolution, just the post lookup.
                        'https://mu.social/profile/did:plc:vggsjzvhakoa7l2m2mguqv4w/post/3mzfkhszhlc2l',
                        'https://mu.social/profile/elenarossini.com/post/3mzfkhszhlc2l',
                        'November 3 aka the last day the little companion will show up.',
                        1,
                    ],
                ];
                for (const [sourceUrl, expectedUrl, text, expectedRequests] of cases) {
                    requests.length = 0;
                    const response = await blueskyHandler.handle(sourceUrl, env);

                    assert.equal(response.success, true, sourceUrl);
                    assert.equal(response.data?.platform, 'bluesky', sourceUrl);
                    assert.equal(response.data?.url, expectedUrl, sourceUrl);
                    assert.equal(
                        response.data?.authorUrl,
                        expectedUrl.replace(/\/post\/.*$/, ''),
                        sourceUrl,
                    );
                    assert.equal(response.data?.description, text, sourceUrl);
                    assert.equal(response.data?.siteName, 'FixEmbed • 🦋 AT Protocol', sourceUrl);
                    // The /public/ link reuses the cached handle and post lookups.
                    assert.equal(requests.length, expectedRequests, sourceUrl);
                    assert.ok(requests.every((url) => url.startsWith('https://public.api.bsky.app/xrpc/')));
                }
                assert.ok(requests.some((url) => url.includes('getPostThread')));
            } finally {
                globalThis.fetch = originalFetch;
                clearAtprotoCaches();
            }
        },
    },
    {
        name: 'unverified AT Protocol-shaped links render nothing and cache the miss',
        run: async () => {
            clearAtprotoCaches();
            const originalFetch = globalThis.fetch;
            const requests: string[] = [];
            globalThis.fetch = async (input) => {
                const url = new URL(String(input));
                requests.push(url.toString());
                if (url.pathname.endsWith('/com.atproto.identity.resolveHandle')) {
                    return url.searchParams.get('handle') === 'real.example-blog.com'
                        ? Response.json({ did: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa' })
                        : Response.json({ error: 'InvalidRequest', message: 'Unable to resolve handle' }, { status: 400 });
                }
                return Response.json({ error: 'NotFound', message: 'Post not found' }, { status: 400 });
            };

            try {
                // A random non-AT site with the same path shape: the handle does not resolve.
                const unknownHandle = 'https://news.example-blog.com/profile/someone.example-blog.com/post/3mzy5hts2g22i';
                // The handle resolves, but no such post exists.
                const missingPost = 'https://news.example-blog.com/profile/real.example-blog.com/post/3mzfkhszhlc2l';
                // A DID that has no such post.
                const missingDidPost = 'https://news.example-blog.com/profile/did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/post/3mzfkhszhlc2l';

                for (const [url, firstRequests] of [
                    [unknownHandle, 1],
                    [missingPost, 2],
                    [missingDidPost, 1],
                ] as const) {
                    requests.length = 0;
                    const first = await blueskyHandler.handle(url, env);
                    assert.equal(first.success, false, url);
                    assert.equal(first.unsupported, true, url);
                    assert.equal(first.data, undefined, url);
                    assert.equal(requests.length, firstRequests, url);

                    requests.length = 0;
                    const second = await blueskyHandler.handle(url, env);
                    assert.equal(second.unsupported, true, url);
                    assert.deepEqual(requests, [], `${url} misses are cached`);
                }

                const api = await app.request(`/api/embed?url=${encodeURIComponent(unknownHandle)}`, {}, env);
                assert.equal(api.status, 404);
                assert.deepEqual(await api.json(), { error: 'Unsupported URL', supported: false });

                const embed = await app.request(
                    `/embed?url=${encodeURIComponent(unknownHandle)}`,
                    { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Discordbot/2.0)' } },
                    env,
                );
                assert.equal(embed.status, 302);
                assert.equal(embed.headers.get('Location'), unknownHandle);
                assert.doesNotMatch(await embed.text(), /FixEmbed Error/);
            } finally {
                globalThis.fetch = originalFetch;
                clearAtprotoCaches();
            }
        },
    },
    {
        name: 'AT Protocol lookups treat AppView outages as unsupported and cache them briefly',
        run: async () => {
            clearAtprotoCaches();
            const originalFetch = globalThis.fetch;
            let requests = 0;
            globalThis.fetch = async () => {
                requests += 1;
                return new Response('unavailable', { status: 503 });
            };
            try {
                const url = 'https://mu.social/profile/outage.example-blog.com/post/3mzfkhszhlc2l';
                const first = await blueskyHandler.handle(url, env);
                const second = await blueskyHandler.handle(url, env);
                assert.equal(first.unsupported, true);
                assert.equal(second.unsupported, true);
                assert.equal(requests, 1);
            } finally {
                globalThis.fetch = originalFetch;
                clearAtprotoCaches();
            }
        },
    },
    {
        name: 'blueskyHandler preserves creator identity and every carousel image',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.includes('resolveHandle')) {
                    return Response.json({ did: 'did:plc:creator' });
                }
                if (url.includes('getPostThread')) {
                    return Response.json({
                        thread: {
                            post: {
                                author: {
                                    did: 'did:plc:creator',
                                    handle: 'creator.bsky.social',
                                    displayName: 'Creator Name',
                                    avatar: 'https://cdn.bsky.app/avatar.jpg',
                                },
                                record: {
                                    text: 'A Bluesky carousel.',
                                    createdAt: '2026-07-13T19:00:00.000Z',
                                },
                                embed: {
                                    images: [
                                        { fullsize: 'https://cdn.bsky.app/one.jpg', thumb: 'https://cdn.bsky.app/one-thumb.jpg', alt: 'One' },
                                        { fullsize: 'https://cdn.bsky.app/two.jpg', thumb: 'https://cdn.bsky.app/two-thumb.jpg', alt: 'Two' },
                                    ],
                                },
                                likeCount: 34,
                                repostCount: 5,
                                replyCount: 12,
                            },
                        },
                    });
                }
                throw new Error('Unexpected request: ' + url);
            };

            try {
                const response = await blueskyHandler.handle(
                    'https://bsky.app/profile/creator.bsky.social/post/abc123',
                    env,
                );

                assert.equal(response.success, true);
                assert.equal(response.data?.authorName, 'Creator Name');
                assert.equal(response.data?.authorHandle, '@creator.bsky.social');
                assert.deepEqual(response.data?.images, [
                    'https://cdn.bsky.app/one.jpg',
                    'https://cdn.bsky.app/two.jpg',
                ]);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'blueskyHandler uses a quote post\'s own video (recordWithMedia) on bsky.app, bskyx.app and fxbsky.app',
        run: async () => {
            clearAtprotoCaches();
            const restore = mockPerryAppView(perryQuotePost());
            try {
                const cases: Array<[string, string, string]> = [
                    ['https://bsky.app/profile/perrydotto.net/post/3n24qxsnkfs2k', 'https://bsky.app', 'FixEmbed • 🦋 Bluesky'],
                    ['https://bskyx.app/profile/perrydotto.net/post/3n24qxsnkfs2k', 'https://bsky.app', 'FixEmbed • 🦋 Bluesky'],
                    // fxbsky.app takes the verified AT Protocol app-host path (#128).
                    ['https://fxbsky.app/profile/perrydotto.net/post/3n24qxsnkfs2k', 'https://fxbsky.app', 'FixEmbed • 🦋 AT Protocol'],
                ];
                for (const [sourceUrl, origin, siteName] of cases) {
                    const response = await blueskyHandler.handle(sourceUrl, env);
                    assert.equal(response.success, true, sourceUrl);
                    assert.equal(response.data?.url, `${origin}/profile/perrydotto.net/post/3n24qxsnkfs2k`, sourceUrl);
                    assert.equal(response.data?.siteName, siteName, sourceUrl);
                    assert.equal(response.data?.description, 'As a voice actor, I had to test this and, WELL');
                    assert.deepEqual(response.data?.video, PERRY_VIDEO, sourceUrl);
                    // The quoted IGN image neither replaces nor joins the post's own video.
                    assert.equal(response.data?.image, undefined, sourceUrl);
                    assert.equal(response.data?.images, undefined, sourceUrl);
                    assert.equal(response.data?.mediaOrigin, undefined, sourceUrl);
                }
            } finally {
                restore();
                clearAtprotoCaches();
            }
        },
    },
    {
        name: 'blueskyHandler reads recordWithMedia images and link cards like a plain post',
        run: async () => {
            const imagesView = (count: number) => ({
                $type: 'app.bsky.embed.images#view',
                images: Array.from({ length: count }, (_, i) => ({
                    fullsize: `https://cdn.bsky.app/img/feed_fullsize/plain/${PERRY_DID}/img${i}`,
                    thumb: `https://cdn.bsky.app/img/feed_thumbnail/plain/${PERRY_DID}/img${i}`,
                    alt: `Image ${i}`,
                })),
            });
            const externalView = {
                $type: 'app.bsky.embed.external#view',
                external: {
                    uri: 'https://example.com/story',
                    title: 'Story',
                    description: 'A linked story.',
                    thumb: 'https://cdn.bsky.app/img/feed_thumbnail/plain/link-thumb',
                },
            };
            const cases: Array<[string, unknown, { image?: string; images?: string[] }]> = [
                ['one image', imagesView(1), { image: `https://cdn.bsky.app/img/feed_fullsize/plain/${PERRY_DID}/img0` }],
                ['five images', imagesView(5), {
                    images: [0, 1, 2, 3].map((i) => `https://cdn.bsky.app/img/feed_fullsize/plain/${PERRY_DID}/img${i}`),
                }],
                ['link card', externalView, { image: 'https://cdn.bsky.app/img/feed_thumbnail/plain/link-thumb' }],
            ];
            for (const [label, media, expected] of cases) {
                for (const [shape, embed] of [
                    ['plain', media],
                    ['recordWithMedia', { $type: 'app.bsky.embed.recordWithMedia#view', media, record: { record: ignQuotedRecord() } }],
                ] as const) {
                    const restore = mockPerryAppView(perryQuotePost(embed));
                    try {
                        const response = await blueskyHandler.handle(
                            'https://bsky.app/profile/perrydotto.net/post/3n24qxsnkfs2k',
                            env,
                        );
                        const message = `${shape} ${label}`;
                        assert.equal(response.success, true, message);
                        assert.equal(response.data?.image, expected.image, message);
                        assert.deepEqual(response.data?.images, expected.images, message);
                        assert.equal(response.data?.video, undefined, message);
                        assert.equal(response.data?.mediaOrigin, undefined, message);
                    } finally {
                        restore();
                    }
                }
            }
        },
    },
    {
        name: 'blueskyHandler falls back to quoted media only when the quoting post has none',
        run: async () => {
            const ignVideoCid = 'bafkreiignvideo';
            const cases: Array<[string, unknown, Record<string, unknown>]> = [
                [
                    'plain quote of an image post',
                    { $type: 'app.bsky.embed.record#view', record: ignQuotedRecord() },
                    { image: IGN_IMAGE, mediaOrigin: 'quote' },
                ],
                [
                    'plain quote of a quote-with-video post uses the quoted video and its author DID',
                    {
                        $type: 'app.bsky.embed.record#view',
                        record: ignQuotedRecord([{
                            $type: 'app.bsky.embed.recordWithMedia#view',
                            media: blueskyVideoView(IGN_DID, ignVideoCid, 1920, 1080),
                            record: { record: { $type: 'app.bsky.embed.record#viewNotFound', uri: 'at://x', notFound: true } },
                        }]),
                    },
                    {
                        video: {
                            url: `https://bsky.social/xrpc/com.atproto.sync.getBlob?did=${encodeURIComponent(IGN_DID)}&cid=${ignVideoCid}`,
                            width: 1920,
                            height: 1080,
                            thumbnail: `https://video.bsky.app/watch/${encodeURIComponent(IGN_DID)}/${ignVideoCid}/thumbnail.jpg`,
                        },
                        mediaOrigin: 'quote',
                    },
                ],
                [
                    'quote of a text-only post',
                    { $type: 'app.bsky.embed.record#view', record: ignQuotedRecord([]) },
                    {},
                ],
                [
                    'quote of a deleted post',
                    {
                        $type: 'app.bsky.embed.record#view',
                        record: {
                            $type: 'app.bsky.embed.record#viewNotFound',
                            uri: `at://${IGN_DID}/app.bsky.feed.post/3n232pnnc2n2l`,
                            notFound: true,
                        },
                    },
                    {},
                ],
                [
                    'quote of a blocked post',
                    {
                        $type: 'app.bsky.embed.record#view',
                        record: { $type: 'app.bsky.embed.record#viewBlocked', uri: 'at://x', blocked: true, author: { did: IGN_DID } },
                    },
                    {},
                ],
            ];
            for (const [label, embed, expected] of cases) {
                const restore = mockPerryAppView(perryQuotePost(embed));
                try {
                    const response = await blueskyHandler.handle(
                        'https://bsky.app/profile/perrydotto.net/post/3n24qxsnkfs2k',
                        env,
                    );
                    assert.equal(response.success, true, label);
                    assert.equal(response.data?.description, 'As a voice actor, I had to test this and, WELL', label);
                    for (const key of ['image', 'images', 'video', 'mediaOrigin'] as const) {
                        assert.deepEqual(response.data?.[key], expected[key], `${label}: ${key}`);
                    }
                } finally {
                    restore();
                }
            }
        },
    },
    {
        name: 'Discord activity status for a Bluesky quote-with-video post carries the video',
        run: async () => {
            clearEmbedMemoryCache();
            clearAtprotoCaches();
            const restore = mockPerryAppView(perryQuotePost());
            try {
                const discord = { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)' } };
                for (const source of [
                    'https://bsky.app/profile/perrydotto.net/post/3n24qxsnkfs2k',
                    'https://fxbsky.app/profile/perrydotto.net/post/3n24qxsnkfs2k',
                ]) {
                    clearEmbedMemoryCache();
                    const embed = await app.request(`/embed?url=${encodeURIComponent(source)}`, discord, env);
                    assert.equal(embed.status, 200, source);
                    const html = await embed.text();
                    const activity = html.match(
                        /href='https:\/\/fixembed\.app\/users\/[^']+\/statuses\/(\d+)' rel='alternate' type='application\/activity\+json'/,
                    );
                    assert.ok(activity, `${source}: Discord card advertises an activity status`);

                    const status = await app.request(`/api/v1/statuses/${activity[1]}`, discord, env);
                    assert.equal(status.status, 200, source);
                    const body = await status.json() as {
                        media_attachments: Array<{
                            type: string;
                            url: string;
                            preview_url: string;
                            meta: { original: { width: number; height: number } };
                        }>;
                    };
                    assert.equal(body.media_attachments.length, 1, source);
                    assert.equal(body.media_attachments[0].type, 'video', source);
                    assert.equal(body.media_attachments[0].url, PERRY_VIDEO.url, source);
                    assert.equal(body.media_attachments[0].preview_url, PERRY_VIDEO.thumbnail, source);
                    assert.equal(body.media_attachments[0].meta.original.width, 720, source);
                    assert.equal(body.media_attachments[0].meta.original.height, 1280, source);
                }
            } finally {
                restore();
                clearEmbedMemoryCache();
                clearAtprotoCaches();
            }
        },
    },
    {
        name: 'blueskyHandler preserves playable video metadata',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.includes('resolveHandle')) {
                    return Response.json({ did: 'did:plc:jofm2b46bneeciyg6gnvmxut' });
                }
                if (url.includes('getPostThread')) {
                    return Response.json({
                        thread: {
                            post: {
                                author: {
                                    did: 'did:plc:jofm2b46bneeciyg6gnvmxut',
                                    handle: 'mysteriousz.bsky.social',
                                    displayName: 'Mysterious Z',
                                    avatar: 'https://cdn.bsky.app/avatar.jpg',
                                },
                                record: {
                                    text: 'Friend showed me what Tokon boots up like on PC.',
                                    createdAt: '2026-07-25T15:02:24.579Z',
                                },
                                embed: {
                                    $type: 'app.bsky.embed.video#view',
                                    cid: 'bafkreivideo',
                                    playlist: 'https://video.bsky.app/watch/did%3Aplc%3Ajofm2b46bneeciyg6gnvmxut/bafkreivideo/playlist.m3u8',
                                    thumbnail: 'https://video.bsky.app/watch/did%3Aplc%3Ajofm2b46bneeciyg6gnvmxut/bafkreivideo/thumbnail.jpg',
                                    aspectRatio: { width: 480, height: 270 },
                                },
                                likeCount: 531,
                                repostCount: 217,
                                replyCount: 11,
                            },
                        },
                    });
                }
                throw new Error('Unexpected request: ' + url);
            };

            try {
                const response = await blueskyHandler.handle(
                    'https://bsky.app/profile/mysteriousz.bsky.social/post/3mri55fykvc26',
                    env,
                );

                assert.equal(response.success, true);
                assert.deepEqual(response.data?.video, {
                    url: 'https://bsky.social/xrpc/com.atproto.sync.getBlob?did=did%3Aplc%3Ajofm2b46bneeciyg6gnvmxut&cid=bafkreivideo',
                    thumbnail: 'https://video.bsky.app/watch/did%3Aplc%3Ajofm2b46bneeciyg6gnvmxut/bafkreivideo/thumbnail.jpg',
                    width: 480,
                    height: 270,
                });
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'redditHandler upgrades low-resolution subreddit icons from community metadata',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.includes('/about.json')) {
                    return new Response(JSON.stringify({
                        data: {
                            community_icon: 'https://styles.redditmedia.com/t5_2t1qf/styles/communityIcon_hd.png?width=256&amp;s=signed',
                        },
                    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                }
                return new Response(JSON.stringify([{
                    data: { children: [{ data: {
                        title: 'usage limits reset for the 5th time today',
                        selftext: '',
                        author: 'Distinct_Ingenuity21',
                        subreddit: 'codex',
                        url: 'https://www.reddit.com/r/codex/comments/1utc8qv/',
                        permalink: '/r/codex/comments/1utc8qv/usage_limits_reset_for_the_5th_time_today/',
                        thumbnail: 'self',
                        is_video: false,
                        created_utc: 1783900800,
                        score: 218,
                        num_comments: 75,
                        sr_detail: {
                            community_icon: 'https://styles.redditmedia.com/t5_2t1qf/styles/communityIcon_small.png?width=64&amp;height=64&amp;s=signed',
                        },
                    } }] },
                }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
            };

            try {
                const response = await redditHandler.handle(
                    'https://www.reddit.com/r/codex/comments/1utc8qv/usage_limits_reset_for_the_5th_time_today/',
                    env,
                );

                assert.equal(response.success, true);
                assert.equal(
                    response.data?.authorAvatar,
                    'https://styles.redditmedia.com/t5_2t1qf/styles/communityIcon_hd.png?width=256&s=signed',
                );
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'redditHandler preserves subreddit identity gallery order and timestamp',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async () => new Response(JSON.stringify([{
                data: { children: [{ data: {
                    title: 'A two-image gallery',
                    selftext: '',
                    author: 'gallery_author',
                    subreddit: 'pics',
                    url: 'https://www.reddit.com/gallery/abc123',
                    permalink: '/r/pics/comments/abc123/a_twoimage_gallery/',
                    thumbnail: 'https://preview.redd.it/thumb.jpg',
                    over_18: true,
                    spoiler: true,
                    is_video: false,
                    created_utc: 1783900800,
                    score: 50,
                    num_comments: 8,
                    sr_detail: {
                        icon_img: 'https://styles.redditmedia.com/subreddit-icon.png?width=256&amp;height=256',
                    },
                    gallery_data: {
                        items: [{ media_id: 'second' }, { media_id: 'first' }],
                    },
                    media_metadata: {
                        first: { status: 'valid', e: 'Image', s: { u: 'https://preview.redd.it/first.png?x=1&amp;y=2' } },
                        second: { status: 'valid', e: 'Image', s: { u: 'https://preview.redd.it/second.png?x=1&amp;y=2' } },
                    },
                } }] },
            }]), { status: 200, headers: { 'Content-Type': 'application/json' } });

            try {
                const response = await redditHandler.handle(
                    'https://www.reddit.com/r/pics/comments/abc123/a_twoimage_gallery/',
                    env,
                );

                assert.equal(response.success, true);
                assert.equal(response.data?.description, '');
                assert.equal(response.data?.authorAvatar, 'https://styles.redditmedia.com/subreddit-icon.png?width=256&height=256');
                assert.equal(response.data?.timestamp, '2026-07-13T00:00:00.000Z');
                assert.equal(response.data?.sensitive, true);
                assert.deepEqual(response.data?.sensitivityTypes, ['nsfw', 'spoiler']);
                assert.deepEqual(response.data?.images, [
                    'https://preview.redd.it/second.png?x=1&y=2',
                    'https://preview.redd.it/first.png?x=1&y=2',
                ]);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'twitterHandler renders valid posts with first-party tweet data',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async () => new Response(JSON.stringify({
                __typename: 'Tweet',
                id_str: '1234567890',
                text: 'A complete first-party FixEmbed tweet',
                user: {
                    name: 'OpenAI',
                    screen_name: 'openai',
                    profile_image_url_https: 'https://pbs.twimg.com/profile_images/openai_normal.jpg',
                },
                created_at: '2026-07-11T00:00:00.000Z',
                favorite_count: 42,
                retweet_count: 5,
                conversation_count: 3,
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });

            try {
                const response = await twitterHandler.handle('https://x.com/openai/status/1234567890', env);

                assert.equal(response.success, true);
                assert.equal(response.source, 'first-party');
                assert.equal(response.data?.title, '@openai');
                assert.equal(response.data?.description, 'A complete first-party FixEmbed tweet');
                assert.equal(response.data?.platform, 'twitter');
                assert.equal(
                    response.data?.authorAvatar,
                    'https://pbs.twimg.com/profile_images/openai.jpg',
                );
                assert.equal(response.redirect, undefined);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'twitterHandler preserves every photo in a carousel',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async () => new Response(JSON.stringify({
                __typename: 'Tweet',
                id_str: '1848831595014459513',
                text: 'Three photos',
                user: {
                    name: 'SpaceX',
                    screen_name: 'SpaceX',
                    profile_image_url_https: 'https://pbs.twimg.com/profile_images/spacex.jpg',
                },
                created_at: '2024-10-22T00:00:00.000Z',
                mediaDetails: [
                    {
                        type: 'photo',
                        media_url_https: 'https://pbs.twimg.com/media/one.jpg',
                        ext_alt_text: 'The first stage on the launch pad at sunrise.',
                    },
                    {
                        type: 'photo',
                        media_url_https: 'https://pbs.twimg.com/media/two.jpg',
                        ext_alt_text: 'The rocket lifting off above the tower.',
                    },
                    {
                        type: 'photo',
                        media_url_https: 'https://pbs.twimg.com/media/three.jpg',
                    },
                ],
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });

            try {
                const response = await twitterHandler.handle(
                    'https://x.com/SpaceX/status/1848831595014459513',
                    env,
                );

                assert.deepEqual(response.data?.images, [
                    'https://pbs.twimg.com/media/one.jpg',
                    'https://pbs.twimg.com/media/two.jpg',
                    'https://pbs.twimg.com/media/three.jpg',
                ]);
                assert.deepEqual(response.data?.mediaDescriptions, [
                    'The first stage on the launch pad at sunrise.',
                    'The rocket lifting off above the tower.',
                    '',
                ]);
                assert.equal(response.data?.image, undefined);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'twitterHandler preserves expanded source links while removing media URLs',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async () => new Response(JSON.stringify({
                __typename: 'Tweet',
                id_str: '2086838198622195759',
                text: [
                    'Roku has started a 24/7 channel that plays AI slop movies.',
                    '',
                    'The channel also runs AI generated ads from various companies.',
                    '',
                    '(Source: https://t.co/DtuBEzSwp0) https://t.co/zH5NE6W17e',
                ].join('\n'),
                user: {
                    name: 'DiscussingFilm',
                    screen_name: 'DiscussingFilm',
                    profile_image_url_https: 'https://pbs.twimg.com/profile_images/discussingfilm.jpg',
                },
                created_at: '2026-08-10T15:32:52.000Z',
                entities: {
                    urls: [{
                        url: 'https://t.co/DtuBEzSwp0',
                        expanded_url: 'https://www.yahoo.com/entertainment/tv/articles/roku-unleashes-24-7-ai-195025392.html',
                        display_url: 'yahoo.com/entertainment/\u2026',
                    }],
                    media: [{
                        type: 'photo',
                        media_url_https: 'https://pbs.twimg.com/media/HPXwSBvWkAApETz.jpg',
                        url: 'https://t.co/zH5NE6W17e',
                    }],
                },
                mediaDetails: [{
                    type: 'photo',
                    media_url_https: 'https://pbs.twimg.com/media/HPXwSBvWkAApETz.jpg',
                    url: 'https://t.co/zH5NE6W17e',
                }],
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });

            try {
                const response = await twitterHandler.handle(
                    'https://x.com/DiscussingFilm/status/2086838198622195759',
                    env,
                );

                assert.equal(
                    response.data?.description,
                    [
                        'Roku has started a 24/7 channel that plays AI slop movies.',
                        '',
                        'The channel also runs AI generated ads from various companies.',
                        '',
                        '(Source: [yahoo.com/entertainment/\u2026](https://www.yahoo.com/entertainment/tv/articles/roku-unleashes-24-7-ai-195025392.html))',
                    ].join('\n'),
                );
                assert.doesNotMatch(response.data?.description || '', /t\.co/);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'twitterHandler uses Grok translation without dropping emoji URLs or quote context',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const fxRequests: string[] = [];
            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.startsWith('https://api.fxtwitter.com/')) {
                    fxRequests.push(url);
                    return Response.json({
                        code: 200,
                        tweet: {
                            id: '1234567890',
                            text: '\u203c\ufe0f \u591a\u304f\u306e\u53cd\u97ff\u3042\u308a\u304c\u3068\u3046\u3054\u3056\u3044\u307e\u3059\u3002',
                            translation: {
                                text: '\u203c\ufe0f Thank you for the many responses.\nhttps://example.com/details',
                                source_lang: 'ja',
                                target_lang: 'en',
                                provider: 'grok',
                            },
                            quote: {
                                id: '456',
                                text: '\u30de\u30a4\u30af\u30e9\u30b9\u30ad\u30f3\u304c\u3001\u3061\u3073\u30ad\u30e3\u30e9GIF\u306b\u2728',
                                translation: {
                                    text: "Mike's class skin in a chibi character GIF \u2728\n"
                                        + '*The usage video is in the reply\n\n'
                                        + 'https://dot-chibiko.chabo.tokyo/',
                                    source_lang: 'ja',
                                    target_lang: 'en',
                                    provider: 'grok',
                                },
                            },
                        },
                    });
                }
                return new Response(JSON.stringify({
                    __typename: 'Tweet',
                    id_str: '1234567890',
                    text: '\u203c\ufe0f \u591a\u304f\u306e\u53cd\u97ff\u3042\u308a\u304c\u3068\u3046\u3054\u3056\u3044\u307e\u3059\u3002',
                    lang: 'ja',
                    user: {
                        name: 'Example',
                        screen_name: 'example',
                        profile_image_url_https: 'https://pbs.twimg.com/profile_images/example.jpg',
                    },
                    quote: {
                        id_str: '456',
                        text: '\u30de\u30a4\u30af\u30e9\u30b9\u30ad\u30f3\u304c\u3001\u3061\u3073\u30ad\u30e3\u30e9GIF\u306b\u2728',
                        user: {
                            name: 'Quoted Author',
                            screen_name: 'quoted',
                            profile_image_url_https: 'https://pbs.twimg.com/profile_images/quoted.jpg',
                        },
                        mediaDetails: [],
                    },
                    created_at: '2026-07-12T00:00:00.000Z',
                }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            };
            let aiCalls = 0;
            const translationEnv: Env = {
                ...env,
                AI: {
                    run: async () => {
                        aiCalls += 1;
                        return { translated_text: 'Workers AI must not translate X posts' };
                    },
                } as unknown as Ai,
            };

            try {
                const response = await twitterHandler.handle(
                    'https://x.com/example/status/1234567890',
                    translationEnv,
                    { language: 'en' },
                );
                const quote = response.data?.sections?.find((section) => section.kind === 'quote');

                assert.equal(
                    response.data?.description,
                    '\u203c\ufe0f Thank you for the many responses.\nhttps://example.com/details',
                );
                assert.equal(
                    quote?.body,
                    "Mike's class skin in a chibi character GIF \u2728\n"
                        + '*The usage video is in the reply\n\n'
                        + 'https://dot-chibiko.chabo.tokyo/',
                );
                assert.deepEqual(response.data?.translation, {
                    sourceLanguage: 'ja',
                    sourceLanguageName: 'Japanese',
                    targetLanguage: 'en',
                    originalUrl: 'https://x.com/example/status/1234567890',
                });
                assert.deepEqual(fxRequests, [
                    'https://api.fxtwitter.com/example/status/1234567890/en',
                ]);
                assert.equal(aiCalls, 0);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'twitterHandler translates a quoted post when the primary X post already matches the target language',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const fxRequests: string[] = [];
            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.startsWith('https://api.fxtwitter.com/')) {
                    fxRequests.push(url);
                    return Response.json({
                        code: 200,
                        tweet: {
                            id: '1234567890',
                            text: 'English primary post',
                            quote: {
                                id: '456',
                                text: '\u5f15\u7528\u3055\u308c\u305f\u6295\u7a3f',
                                translation: {
                                    text: 'Quoted post context \u2728\nhttps://example.com/context',
                                    source_lang: 'ja',
                                    target_lang: 'en',
                                    provider: 'grok',
                                },
                            },
                        },
                    });
                }
                return Response.json({
                    __typename: 'Tweet',
                    id_str: '1234567890',
                    text: 'English primary post',
                    lang: 'en',
                    user: {
                        name: 'Example',
                        screen_name: 'example',
                        profile_image_url_https: 'https://pbs.twimg.com/profile_images/example.jpg',
                    },
                    quote: {
                        id_str: '456',
                        text: '\u5f15\u7528\u3055\u308c\u305f\u6295\u7a3f',
                        user: {
                            name: 'Quoted Author',
                            screen_name: 'quoted',
                            profile_image_url_https: 'https://pbs.twimg.com/profile_images/quoted.jpg',
                        },
                        mediaDetails: [],
                    },
                    created_at: '2026-07-12T00:00:00.000Z',
                });
            };

            try {
                const response = await twitterHandler.handle(
                    'https://x.com/example/status/1234567890',
                    env,
                    { language: 'en' },
                );
                const quote = response.data?.sections?.find((section) => section.kind === 'quote');

                assert.equal(response.data?.description, 'English primary post');
                assert.equal(
                    quote?.body,
                    'Quoted post context \u2728\nhttps://example.com/context',
                );
                assert.deepEqual(response.data?.translation, {
                    sourceLanguage: 'ja',
                    sourceLanguageName: 'Japanese',
                    targetLanguage: 'en',
                    originalUrl: 'https://x.com/example/status/1234567890',
                });
                assert.deepEqual(fxRequests, [
                    'https://api.fxtwitter.com/example/status/1234567890/en',
                ]);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'twitterHandler rejects mismatched or unbound FxTwitter translation identities',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const scenarios = [
                {
                    translatedTweet: {
                        id: '9999999999',
                        translation: {
                            text: 'Wrong primary translation',
                            source_lang: 'ja',
                            target_lang: 'en',
                        },
                        quote: {
                            id: '456',
                            translation: {
                                text: 'Wrong quote translation',
                                source_lang: 'ja',
                                target_lang: 'en',
                            },
                        },
                    },
                },
                {
                    translatedTweet: {
                        id: '1234567890',
                        quote: {
                            translation: {
                                text: 'Unbound quote translation',
                                source_lang: 'ja',
                                target_lang: 'en',
                            },
                        },
                    },
                },
            ];

            try {
                for (const scenario of scenarios) {
                    globalThis.fetch = async (input) => {
                        if (String(input).startsWith('https://api.fxtwitter.com/')) {
                            return Response.json({ code: 200, tweet: scenario.translatedTweet });
                        }
                        return Response.json({
                            __typename: 'Tweet',
                            id_str: '1234567890',
                            text: '\u5143\u306e\u6295\u7a3f',
                            lang: 'ja',
                            user: {
                                name: 'Example',
                                screen_name: 'example',
                                profile_image_url_https: 'https://pbs.twimg.com/profile_images/example.jpg',
                            },
                            quote: {
                                id_str: '456',
                                text: '\u5143\u306e\u5f15\u7528\u6295\u7a3f',
                                user: {
                                    name: 'Quoted Author',
                                    screen_name: 'quoted',
                                    profile_image_url_https: 'https://pbs.twimg.com/profile_images/quoted.jpg',
                                },
                                mediaDetails: [],
                            },
                            created_at: '2026-07-12T00:00:00.000Z',
                        });
                    };

                    const response = await twitterHandler.handle(
                        'https://x.com/example/status/1234567890',
                        env,
                        { language: 'en' },
                    );
                    const quote = response.data?.sections?.find(
                        (section) => section.kind === 'quote',
                    );

                    assert.equal(response.data?.description, '\u5143\u306e\u6295\u7a3f');
                    assert.equal(quote?.body, '\u5143\u306e\u5f15\u7528\u6295\u7a3f');
                    assert.equal(response.data?.translation, undefined);
                }
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'normalizeLanguage folds Chinese regional and script tags into zh or zh-tw',
        run: () => {
            const cases: Array<[unknown, string | undefined]> = [
                ['ja', 'ja'],
                ['KO', 'ko'],
                [' fr ', 'fr'],
                ['zh', 'zh'],
                ['zh-cn', 'zh'],
                ['zh-CN', 'zh'],
                ['zh_Hans', 'zh'],
                ['zh-sg', 'zh'],
                ['zh-tw', 'zh-tw'],
                ['zh-TW', 'zh-tw'],
                ['zh-hant', 'zh-tw'],
                ['zh_Hant', 'zh-tw'],
                ['zh-hk', 'zh-tw'],
                ['zh-hant-tw', 'zh-tw'],
                ['en-us', undefined],
                ['japanese', undefined],
                ['zh-xx', undefined],
                ['', undefined],
                [undefined, undefined],
            ];
            for (const [input, expected] of cases) {
                assert.equal(normalizeLanguage(input), expected, `normalizeLanguage(${String(input)})`);
            }
            assert.equal(languageName('zh-cn'), 'Chinese');
            assert.equal(languageName('zh-hant'), 'Chinese (Traditional)');
            assert.equal(languageName('ja'), 'Japanese');
        },
    },
    {
        name: 'twitterHandler translates English X posts into ja, zh, zh-cn, zh-tw, zh-hant, ko, and fr',
        run: async () => {
            const originalFetch = globalThis.fetch;
            // What FxTwitter returns for each translation path (observed live, November 2026).
            const fxTranslations: Record<string, { target_lang: string; text: string }> = {
                ja: { target_lang: 'ja', text: 'ただ twttr をセットアップ中' },
                'zh-cn': { target_lang: 'zh-cn', text: '刚在设置我的 twttr' },
                'zh-tw': { target_lang: 'zh-tw', text: '正在設定我的 twttr' },
                ko: { target_lang: 'ko', text: '내 twttr 설정 중이야' },
                fr: { target_lang: 'fr', text: 'juste en train de configurer mon twttr' },
            };
            const cases: Array<{ requested: string; fxPath: string; target: string }> = [
                { requested: 'ja', fxPath: 'ja', target: 'ja' },
                { requested: 'zh', fxPath: 'zh-cn', target: 'zh' },
                { requested: 'zh-cn', fxPath: 'zh-cn', target: 'zh' },
                { requested: 'zh-CN', fxPath: 'zh-cn', target: 'zh' },
                { requested: 'zh-tw', fxPath: 'zh-tw', target: 'zh-tw' },
                { requested: 'zh-hant', fxPath: 'zh-tw', target: 'zh-tw' },
                { requested: 'ko', fxPath: 'ko', target: 'ko' },
                { requested: 'fr', fxPath: 'fr', target: 'fr' },
            ];

            try {
                for (const { requested, fxPath, target } of cases) {
                    const fxRequests: string[] = [];
                    globalThis.fetch = async (input) => {
                        const url = String(input);
                        if (url.startsWith('https://api.fxtwitter.com/')) {
                            fxRequests.push(url);
                            const path = url.split('/').pop() || '';
                            const translation = fxTranslations[path];
                            return Response.json({
                                code: 200,
                                tweet: {
                                    id: '20',
                                    text: 'just setting up my twttr',
                                    lang: 'en',
                                    ...(translation ? {
                                        translation: {
                                            ...translation,
                                            source_lang: 'en',
                                            source_lang_en: 'English',
                                            provider: 'grok',
                                        },
                                    } : {}),
                                },
                            });
                        }
                        return Response.json({
                            __typename: 'Tweet',
                            id_str: '20',
                            text: 'just setting up my twttr',
                            lang: 'en',
                            user: {
                                name: 'jack',
                                screen_name: 'jack',
                                profile_image_url_https: 'https://pbs.twimg.com/profile_images/jack.jpg',
                            },
                            created_at: '2006-03-21T20:50:14.000Z',
                        });
                    };

                    const response = await twitterHandler.handle(
                        'https://x.com/jack/status/20',
                        env,
                        { language: requested },
                    );

                    assert.equal(response.source, 'first-party', requested);
                    assert.deepEqual(fxRequests, [
                        `https://api.fxtwitter.com/jack/status/20/${fxPath}`,
                    ], requested);
                    assert.equal(response.data?.description, fxTranslations[fxPath].text, requested);
                    assert.deepEqual(response.data?.translation, {
                        sourceLanguage: 'en',
                        sourceLanguageName: 'English',
                        targetLanguage: target,
                        originalUrl: 'https://x.com/jack/status/20',
                    }, requested);
                    assert.equal(response.translationUnavailable, undefined, requested);
                }
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'twitterHandler fallback accepts FxTwitter regional Chinese codes',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const fxRequests: string[] = [];
            globalThis.fetch = async (input) => {
                const url = String(input);
                if (!url.startsWith('https://api.fxtwitter.com/')) {
                    return new Response('unavailable', { status: 503 });
                }
                fxRequests.push(url);
                return Response.json({
                    code: 200,
                    tweet: {
                        id: '20',
                        text: 'just setting up my twttr',
                        lang: 'en',
                        author: {
                            name: 'jack',
                            screen_name: 'jack',
                            avatar_url: 'https://pbs.twimg.com/profile_images/jack_normal.jpg',
                        },
                        translation: {
                            text: '正在設定我的 twttr',
                            source_lang: 'en',
                            target_lang: 'zh-tw',
                            provider: 'grok',
                        },
                    },
                });
            };

            try {
                const response = await twitterHandler.handle(
                    'https://x.com/jack/status/20',
                    env,
                    { language: 'zh-Hant' },
                );

                assert.equal(response.source, 'fallback');
                assert.equal(response.data?.description, '正在設定我的 twttr');
                assert.equal(response.data?.translation?.targetLanguage, 'zh-tw');
                assert.equal(response.data?.translation?.sourceLanguageName, 'English');
                assert.deepEqual(fxRequests, ['https://api.fxtwitter.com/jack/status/20/zh-tw']);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'twitterHandler retries FxTwitter when an expected translation is missing',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const firstPartyTweet = (lang: string) => Response.json({
                __typename: 'Tweet',
                id_str: '20',
                text: 'just setting up my twttr',
                lang,
                user: {
                    name: 'jack',
                    screen_name: 'jack',
                    profile_image_url_https: 'https://pbs.twimg.com/profile_images/jack.jpg',
                },
                created_at: '2006-03-21T20:50:14.000Z',
            });
            const scenarios = [
                // FxTwitter drops the translation field on some requests, then returns it.
                { language: 'ja', lang: 'en', missesBeforeSuccess: 2, expectedRequests: 3, translated: true },
                // Every attempt misses: keep the original card, flag it, and stop after four tries.
                { language: 'zh', lang: 'en', missesBeforeSuccess: 99, expectedRequests: 4, translated: false },
                // A post already in the target language never gets a translation, so don't retry.
                { language: 'zh', lang: 'zh', missesBeforeSuccess: 99, expectedRequests: 0, translated: false },
            ];

            try {
                for (const scenario of scenarios) {
                    let fxRequests = 0;
                    globalThis.fetch = async (input) => {
                        const url = String(input);
                        if (!url.startsWith('https://api.fxtwitter.com/')) {
                            return firstPartyTweet(scenario.lang);
                        }
                        fxRequests += 1;
                        const translated = fxRequests > scenario.missesBeforeSuccess;
                        return Response.json({
                            code: 200,
                            tweet: {
                                id: '20',
                                text: 'just setting up my twttr',
                                lang: scenario.lang,
                                ...(translated ? {
                                    translation: {
                                        text: 'ただ twttr をセットアップ中',
                                        source_lang: 'en',
                                        target_lang: 'ja',
                                    },
                                } : {}),
                            },
                        });
                    };

                    const response = await twitterHandler.handle(
                        'https://x.com/jack/status/20',
                        env,
                        { language: scenario.language },
                    );
                    const label = `${scenario.language} from ${scenario.lang}`;

                    assert.equal(fxRequests, scenario.expectedRequests, label);
                    assert.equal(Boolean(response.data?.translation), scenario.translated, label);
                    if (!scenario.translated) {
                        assert.equal(response.data?.description, 'just setting up my twttr', label);
                    }
                    assert.equal(
                        response.translationUnavailable,
                        scenario.expectedRequests === 4 ? true : undefined,
                        label,
                    );
                }
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: '/api/embed does not cache an X card whose requested translation was missing',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const originalCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
            const entries = new Map<string, Response>();
            const pendingWrites: Promise<unknown>[] = [];
            const cacheKey = (key: Request | string) => typeof key === 'string' ? key : key.url;
            const executionContext = {
                waitUntil(promise: Promise<unknown>) { pendingWrites.push(promise); },
                passThroughOnException() {},
            } as ExecutionContext;
            let fxAvailable = false;

            Object.defineProperty(globalThis, 'caches', {
                configurable: true,
                value: {
                    async open() {
                        return {
                            async match(key: Request | string) {
                                return entries.get(cacheKey(key))?.clone();
                            },
                            async put(key: Request | string, response: Response) {
                                entries.set(cacheKey(key), response.clone());
                            },
                        };
                    },
                },
            });
            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.startsWith('https://api.fxtwitter.com/')) {
                    return Response.json({
                        code: 200,
                        tweet: {
                            id: '20',
                            text: 'just setting up my twttr',
                            lang: 'en',
                            ...(fxAvailable ? {
                                translation: {
                                    text: 'ただ twttr をセットアップ中',
                                    source_lang: 'en',
                                    target_lang: 'ja',
                                },
                            } : {}),
                        },
                    });
                }
                return Response.json({
                    __typename: 'Tweet',
                    id_str: '20',
                    text: 'just setting up my twttr',
                    lang: 'en',
                    user: { name: 'jack', screen_name: 'jack' },
                    created_at: '2006-03-21T20:50:14.000Z',
                });
            };

            try {
                const cacheEnv = { ...env, ENABLE_CACHE: 'true', CACHE_TTL: '300' };
                const source = encodeURIComponent('https://x.com/jack/status/20');
                const missed = await app.request(`/api/embed?url=${source}&lang=ja`, {}, cacheEnv, executionContext);
                await Promise.all(pendingWrites.splice(0));
                const missedPayload = await missed.json() as { data?: { translation?: unknown } };

                assert.equal(missed.status, 200);
                assert.equal(missedPayload.data?.translation, undefined);
                assert.equal(missed.headers.get('X-FixEmbed-Cache'), null);
                assert.equal(entries.size, 0);

                fxAvailable = true;
                const recovered = await app.request(`/api/embed?url=${source}&lang=ja`, {}, cacheEnv, executionContext);
                await Promise.all(pendingWrites.splice(0));
                const recoveredPayload = await recovered.json() as {
                    data?: { translation?: { targetLanguage?: string } };
                };

                assert.equal(recoveredPayload.data?.translation?.targetLanguage, 'ja');
                assert.equal(recovered.headers.get('X-FixEmbed-Cache'), 'MISS');
                assert.equal(entries.size, 1);
            } finally {
                globalThis.fetch = originalFetch;
                if (originalCaches) Object.defineProperty(globalThis, 'caches', originalCaches);
                else delete (globalThis as { caches?: unknown }).caches;
            }
        },
    },
    {
        name: 'X activity statuses keep a Traditional Chinese translation request',
        run: async () => {
            const html = generateEmbedHTML({
                title: '@jack',
                description: '正在設定我的 twttr',
                url: 'https://x.com/jack/status/20',
                siteName: 'FixEmbed • X',
                authorName: 'jack',
                authorHandle: '@jack',
                platform: 'twitter',
                translation: {
                    sourceLanguage: 'en',
                    sourceLanguageName: 'English',
                    targetLanguage: 'zh-tw',
                    originalUrl: 'https://x.com/jack/status/20',
                },
            }, 'Discordbot/2.0');
            const status = html.match(/\/users\/jack\/statuses\/(\d+)/)?.[1];
            assert.ok(status);

            const originalFetch = globalThis.fetch;
            const fxRequests: string[] = [];
            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.startsWith('https://api.fxtwitter.com/')) {
                    fxRequests.push(url);
                    return Response.json({
                        code: 200,
                        tweet: {
                            id: '20',
                            text: 'just setting up my twttr',
                            lang: 'en',
                            translation: {
                                text: '正在設定我的 twttr',
                                source_lang: 'en',
                                target_lang: 'zh-tw',
                            },
                        },
                    });
                }
                return Response.json({
                    __typename: 'Tweet',
                    id_str: '20',
                    text: 'just setting up my twttr',
                    lang: 'en',
                    user: { name: 'jack', screen_name: 'jack' },
                    created_at: '2006-03-21T20:50:14.000Z',
                });
            };

            try {
                const response = await app.request(`/users/jack/statuses/${status}`, {}, env);
                const activity = await response.json() as { content?: string };

                assert.equal(response.status, 200);
                assert.deepEqual(fxRequests, ['https://api.fxtwitter.com/jack/status/20/zh-tw']);
                assert.match(activity.content || '', /正在設定我的 twttr/);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'Workers AI translation maps zh-cn to zh and skips unsupported Traditional Chinese',
        run: async () => {
            const targets: string[] = [];
            const translationEnv: Env = {
                ...env,
                AI: {
                    run: async (_model: string, input: { target_lang?: string }) => {
                        targets.push(String(input.target_lang));
                        return { translated_text: '谢谢你们的回复。' };
                    },
                } as unknown as Ai,
            };
            const result = {
                success: true,
                data: {
                    title: 'r/FixEmbed • Thanks',
                    description: 'Thank you for all of the replies to this announcement.',
                    url: 'https://reddit.com/r/FixEmbed/comments/abc/post/',
                    platform: 'reddit',
                    sourceLanguage: 'en',
                },
            } as HandlerResponse;

            const simplified = await applyRequestedTranslation(result, translationEnv, { language: 'zh-CN' });
            assert.equal(simplified.data?.translation?.targetLanguage, 'zh');
            assert.ok(targets.length > 0);
            assert.ok(targets.every((target) => target === 'zh'));

            targets.length = 0;
            const traditional = await applyRequestedTranslation(result, translationEnv, { language: 'zh-hant' });
            assert.equal(traditional, result);
            assert.deepEqual(targets, []);
        },
    },
    {
        name: 'normalizeGraphQLTweet reads video from a unified card when the entities carry no media',
        run: () => {
            const normalized = normalizeGraphQLTweet({
                __typename: 'Tweet',
                rest_id: '2123813017855103449',
                card: geminiUnifiedCard('array'),
                core: { user_results: { result: {
                    core: { name: 'Google Gemini', screen_name: 'GeminiApp' },
                    avatar: { image_url: 'https://pbs.twimg.com/profile_images/gemini.jpg' },
                } } },
                legacy: {
                    id_str: '2123813017855103449',
                    full_text: 'Create GIFs in Gemini.',
                    created_at: 'Fri Nov 20 17:00:00 +0000 2026',
                    entities: {},
                },
            });
            assert.equal(normalized?.mediaDetails?.length, 1);
            assert.equal(normalized?.mediaDetails?.[0].type, 'video');
            assert.equal(normalized?.mediaDetails?.[0].media_url_https, GEMINI_VIDEO_THUMBNAIL);

            const withEntityMedia = normalizeGraphQLTweet({
                __typename: 'Tweet',
                rest_id: '1',
                card: geminiUnifiedCard('array'),
                core: { user_results: { result: {
                    core: { name: 'A', screen_name: 'a' },
                    avatar: { image_url: 'https://pbs.twimg.com/profile_images/a.jpg' },
                } } },
                legacy: {
                    full_text: 'Own photo.',
                    extended_entities: { media: [{ type: 'photo', media_url_https: 'https://pbs.twimg.com/media/own.jpg' }] },
                },
            });
            assert.deepEqual(
                withEntityMedia?.mediaDetails?.map((item) => item.media_url_https),
                ['https://pbs.twimg.com/media/own.jpg'],
                'post media in the entities wins over card media',
            );
        },
    },
    {
        name: 'X unified-card video reaches /api/embed, the Discord /embed card, and the activity status',
        run: async () => {
            clearEmbedMemoryCache();
            const source = 'https://x.com/GeminiApp/status/2123813017855103449';
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.endsWith('/1.1/guest/activate.json')) {
                    return Response.json({ guest_token: 'guest-123' });
                }
                if (url.includes('/graphql/') && url.includes('/TweetResultByRestId')) {
                    return Response.json({ data: { tweetResult: { result: {
                        __typename: 'Tweet',
                        rest_id: '2123813017855103449',
                        card: geminiUnifiedCard('array'),
                        core: { user_results: { result: {
                            core: { name: 'Google Gemini', screen_name: 'GeminiApp' },
                            avatar: { image_url: 'https://pbs.twimg.com/profile_images/gemini_normal.jpg' },
                        } } },
                        views: { count: '125000' },
                        legacy: {
                            id_str: '2123813017855103449',
                            full_text: 'Create GIFs in Gemini.',
                            created_at: 'Fri Nov 20 17:00:00 +0000 2026',
                            entities: {},
                            favorite_count: 900,
                            retweet_count: 80,
                            reply_count: 70,
                            lang: 'en',
                        },
                    } } } });
                }
                throw new Error(`Unexpected request: ${url}`);
            };
            try {
                const api = await app.request(`/api/embed?url=${encodeURIComponent(source)}`, {}, env);
                assert.equal(api.status, 200);
                const body = await api.json() as { source: string; data: EmbedData };
                assert.equal(body.source, 'first-party');
                assert.deepEqual(body.data.video, {
                    url: GEMINI_VIDEO_MP4,
                    width: 720,
                    height: 720,
                    thumbnail: GEMINI_VIDEO_THUMBNAIL,
                    mediaType: 'video',
                });
                assert.equal(body.data.image, GEMINI_VIDEO_THUMBNAIL);
                assert.equal(body.data.images, undefined);

                clearEmbedMemoryCache();
                const discord = { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)' } };
                const embed = await app.request(`/embed?url=${encodeURIComponent(source)}`, discord, env);
                assert.equal(embed.status, 200);
                const html = await embed.text();
                assert.match(html, /<meta name="twitter:card" content="player">/);
                const activity = html.match(
                    /href='https:\/\/fixembed\.app\/users\/[^']+\/statuses\/(\d+)' rel='alternate' type='application\/activity\+json'/,
                );
                assert.ok(activity, 'Discord card advertises an activity status');

                const status = await app.request(`/api/v1/statuses/${activity[1]}`, discord, env);
                assert.equal(status.status, 200);
                const statusBody = await status.json() as {
                    media_attachments: Array<{
                        type: string;
                        url: string;
                        preview_url: string;
                        meta: { original: { width: number; height: number } };
                    }>;
                };
                assert.equal(statusBody.media_attachments.length, 1);
                assert.equal(statusBody.media_attachments[0].type, 'video');
                assert.equal(statusBody.media_attachments[0].url, GEMINI_VIDEO_MP4);
                assert.equal(statusBody.media_attachments[0].preview_url, GEMINI_VIDEO_THUMBNAIL);
                assert.equal(statusBody.media_attachments[0].meta.original.width, 720);
                assert.equal(statusBody.media_attachments[0].meta.original.height, 720);
            } finally {
                globalThis.fetch = originalFetch;
                clearEmbedMemoryCache();
            }
        },
    },
    {
        name: 'selectTwitterVideoVariant caps X video at 1080p and an estimated-size budget',
        run: () => {
            const tesla = selectTwitterVideoVariant(TESLA_VARIANTS, 46506);
            assert.deepEqual(tesla, { url: TESLA_VIDEO_1080, bitrate: 10368000, width: 1920, height: 1080 });

            // Two minutes of 1080p at 10.4 Mbps estimates at ~155 MB, so 720p is sent instead.
            assert.equal(selectTwitterVideoVariant(TESLA_VARIANTS, 120000)?.url, TESLA_VIDEO_720);
            // Without a duration only the frame cap applies.
            assert.equal(selectTwitterVideoVariant(TESLA_VARIANTS)?.url, TESLA_VIDEO_1080);
            // Even the smallest variant over budget: send the smallest rather than nothing.
            assert.equal(
                selectTwitterVideoVariant(TESLA_VARIANTS, 3_600_000)?.url,
                `${TESLA_VIDEO_BASE}/vid/avc1/480x270/q3da8s2G4pFdyIbp.mp4?tag=29`,
            );

            const portrait = selectTwitterVideoVariant([
                { bitrate: 632000, content_type: 'video/mp4', url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/320x568/a.mp4' },
                { bitrate: 10368000, content_type: 'video/mp4', url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/1080x1920/b.mp4' },
                { bitrate: 25128000, content_type: 'video/mp4', url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/2160x3840/c.mp4' },
            ], 20000);
            assert.deepEqual(
                [portrait?.width, portrait?.height],
                [1080, 1920],
                'portrait 1080x1920 is within the 1080p cap',
            );

            // Only 4K offered: the smallest variant still beats sending nothing.
            assert.equal(
                selectTwitterVideoVariant([{ bitrate: 25128000, content_type: 'video/mp4', url: TESLA_VIDEO_4K }], 46506)?.url,
                TESLA_VIDEO_4K,
            );
            // GIF mp4s carry no size in the URL and no bitrate.
            assert.deepEqual(
                selectTwitterVideoVariant([{ bitrate: 0, content_type: 'video/mp4', url: 'https://video.twimg.com/tweet_video/reaction.mp4' }]),
                { url: 'https://video.twimg.com/tweet_video/reaction.mp4', bitrate: undefined },
            );
            assert.equal(selectTwitterVideoVariant([TESLA_VARIANTS[0]]), undefined, 'HLS playlists are never chosen');
        },
    },
    {
        name: 'X 4K posts embed the 1080p variant at its real size on every path',
        run: async () => {
            const source = 'https://x.com/Tesla/status/2124222447855743019';
            const tesla = {
                core: { user_results: { result: {
                    core: { name: 'Tesla', screen_name: 'Tesla' },
                    avatar: { image_url: 'https://pbs.twimg.com/profile_images/tesla.jpg' },
                } } },
            };
            const fxTweet = {
                id: '2124222447855743019',
                url: source,
                text: 'Tesla video',
                author: { name: 'Tesla', screen_name: 'Tesla', avatar_url: 'https://pbs.twimg.com/profile_images/tesla.jpg' },
                created_at: 'Sat Nov 21 12:00:00 +0000 2026',
                media: { videos: [{
                    type: 'video',
                    url: TESLA_VIDEO_4K,
                    thumbnail_url: TESLA_THUMBNAIL,
                    width: 3840,
                    height: 2160,
                    duration: 46.506,
                    variants: TESLA_VARIANTS,
                }] },
            };
            const expected = { url: TESLA_VIDEO_1080, width: 1920, height: 1080, thumbnail: TESLA_THUMBNAIL, mediaType: 'video' };
            const originalFetch = globalThis.fetch;
            for (const path of ['graphql', 'syndication', 'fxtwitter'] as const) {
                globalThis.fetch = async (input) => {
                    const url = String(input);
                    if (url.endsWith('/1.1/guest/activate.json')) return Response.json({ guest_token: 'guest-123' });
                    if (url.includes('/graphql/')) {
                        if (path !== 'graphql') return new Response('rate limited', { status: 429 });
                        return Response.json({ data: { tweetResult: { result: {
                            __typename: 'Tweet',
                            rest_id: '2124222447855743019',
                            ...tesla,
                            legacy: {
                                id_str: '2124222447855743019',
                                full_text: 'Tesla video https://t.co/video',
                                created_at: 'Sat Nov 21 12:00:00 +0000 2026',
                                extended_entities: { media: [teslaVideoMedia()] },
                            },
                        } } } });
                    }
                    if (url.startsWith('https://cdn.syndication.twimg.com/tweet-result')) {
                        if (path !== 'syndication') return new Response('missing', { status: 404 });
                        return Response.json({
                            __typename: 'Tweet',
                            id_str: '2124222447855743019',
                            text: 'Tesla video',
                            user: { name: 'Tesla', screen_name: 'Tesla', profile_image_url_https: 'https://pbs.twimg.com/profile_images/tesla.jpg' },
                            created_at: '2026-11-21T12:00:00.000Z',
                            mediaDetails: [teslaVideoMedia()],
                        });
                    }
                    if (url.startsWith('https://api.fxtwitter.com/')) return Response.json({ code: 200, tweet: fxTweet });
                    throw new Error(`Unexpected request: ${url}`);
                };
                try {
                    const response = await twitterHandler.handle(source, env);
                    assert.equal(response.source, path === 'fxtwitter' ? 'fallback' : 'first-party', path);
                    assert.deepEqual(response.data?.video, expected, path);
                } finally {
                    globalThis.fetch = originalFetch;
                }
            }
        },
    },
    {
        name: 'twitterHandler reads unified-card video from the syndication fallback',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.endsWith('/1.1/guest/activate.json')) {
                    return Response.json({ guest_token: 'guest-123' });
                }
                if (url.includes('/graphql/')) return new Response('rate limited', { status: 429 });
                if (url.startsWith('https://cdn.syndication.twimg.com/tweet-result')) {
                    return Response.json({
                        __typename: 'Tweet',
                        id_str: '2123813017855103449',
                        text: 'Create GIFs in Gemini.',
                        user: {
                            name: 'Google Gemini',
                            screen_name: 'GeminiApp',
                            profile_image_url_https: 'https://pbs.twimg.com/profile_images/gemini.jpg',
                        },
                        created_at: '2026-11-20T17:00:00.000Z',
                        entities: { hashtags: [], urls: [], user_mentions: [], symbols: [] },
                        card: geminiUnifiedCard('object'),
                    });
                }
                throw new Error(`Unexpected request: ${url}`);
            };
            try {
                const response = await twitterHandler.handle(
                    'https://x.com/GeminiApp/status/2123813017855103449',
                    env,
                );
                assert.equal(response.source, 'first-party');
                assert.equal(response.data?.video?.url, GEMINI_VIDEO_MP4);
                assert.equal(response.data?.video?.thumbnail, GEMINI_VIDEO_THUMBNAIL);
                assert.equal(response.data?.video?.width, response.data?.video?.height);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'normalizeGraphQLTweet decodes HTML entities in primary and quoted post text',
        run: () => {
            const normalized = normalizeGraphQLTweet({
                __typename: 'Tweet',
                rest_id: '2078923298616836503',
                core: { user_results: { result: {
                    core: { name: 'j aubrey', screen_name: 'jaubreyYT' },
                    avatar: { image_url: 'https://pbs.twimg.com/profile_images/primary.jpg' },
                } } },
                legacy: {
                    id_str: '2078923298616836503',
                    full_text: 'Wait &amp; see what happens',
                    created_at: 'Sun Jul 19 00:00:00 +0000 2026',
                    entities: { urls: [{
                        url: 'https://t.co/source123',
                        expanded_url: 'https://example.com/report',
                        display_url: 'example.com/report',
                    }] },
                },
                quoted_status_result: { result: {
                    __typename: 'Tweet',
                    rest_id: '2078910000000000000',
                    core: { user_results: { result: {
                        core: { name: 'Daily Loud', screen_name: 'DailyLoud' },
                        avatar: { image_url: 'https://pbs.twimg.com/profile_images/quoted.jpg' },
                    } } },
                    legacy: {
                        id_str: '2078910000000000000',
                        full_text: 'Leaked bodycam footage of Andrew Tate &amp; Tristan Tate\u2019s arrest shows Duel owner Monarch and Freakbob \ud83d\udc40',
                    },
                } },
            });

            assert.equal(normalized?.text, 'Wait & see what happens');
            assert.deepEqual(normalized?.entities?.urls, [{
                url: 'https://t.co/source123',
                expanded_url: 'https://example.com/report',
                display_url: 'example.com/report',
            }]);
            assert.equal(
                normalized?.quote?.text,
                'Leaked bodycam footage of Andrew Tate & Tristan Tate\u2019s arrest shows Duel owner Monarch and Freakbob \ud83d\udc40',
            );
        },
    },
    {
        name: 'twitterHandler renders GraphQL polls quotes notes articles and Community Notes',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.endsWith('/1.1/guest/activate.json')) {
                    return new Response(JSON.stringify({ guest_token: 'guest-123' }), { status: 200 });
                }
                if (url.includes('/graphql/') && url.includes('/TweetResultByRestId')) {
                    return new Response(JSON.stringify({
                        data: {
                            tweetResult: {
                                result: {
                                    __typename: 'Tweet',
                                    rest_id: '2000000000000000000',
                                    core: { user_results: { result: {
                                        core: { name: 'Primary Author', screen_name: 'primary' },
                                        avatar: { image_url: 'https://pbs.twimg.com/profile_images/primary.jpg' },
                                        is_blue_verified: true,
                                        verification: { verified_type: 'Business' },
                                    } } },
                                    legacy: {
                                        id_str: '2000000000000000000',
                                        full_text: 'Truncated note…',
                                        created_at: 'Sun Jul 12 00:00:00 +0000 2026',
                                        favorite_count: 100,
                                        retweet_count: 20,
                                        quote_count: 5,
                                        reply_count: 4,
                                        lang: 'en',
                                        entities: { urls: [], media: [] },
                                        extended_entities: { media: [
                                            {
                                                type: 'photo',
                                                media_url_https: 'https://pbs.twimg.com/media/root-one.jpg',
                                                ext_alt_text: 'The first image described by its author.',
                                            },
                                            { type: 'photo', media_url_https: 'https://pbs.twimg.com/media/root-two.jpg' },
                                        ] },
                                    },
                                    note_tweet: { note_tweet_results: { result: {
                                        text: 'The complete long-form note text.',
                                        entity_set: { urls: [], media: [] },
                                    } } },
                                    card: { legacy: { name: 'poll2choice_text_only', binding_values: [
                                        { key: 'choice1_label', value: { string_value: 'Yes' } },
                                        { key: 'choice1_count', value: { string_value: '75' } },
                                        { key: 'choice2_label', value: { string_value: 'No' } },
                                        { key: 'choice2_count', value: { string_value: '25' } },
                                        { key: 'end_datetime_utc', value: { string_value: '2026-07-11T00:00:00Z' } },
                                        { key: 'counts_are_final', value: { boolean_value: true } },
                                    ] } },
                                    quoted_status_result: { result: {
                                        __typename: 'Tweet',
                                        rest_id: '1999999999999999999',
                                        core: { user_results: { result: {
                                            core: { name: 'Quoted Author', screen_name: 'quoted' },
                                            avatar: { image_url: 'https://pbs.twimg.com/profile_images/quoted.jpg' },
                                            is_blue_verified: true,
                                            verification: { verified_type: 'Government' },
                                        } } },
                                        legacy: {
                                            id_str: '1999999999999999999',
                                            full_text: 'Quoted post body',
                                            created_at: 'Sat Jul 11 00:00:00 +0000 2026',
                                            entities: { urls: [], media: [] },
                                            extended_entities: { media: [{
                                                type: 'animated_gif',
                                                media_url_https: 'https://pbs.twimg.com/media/quoted-gif.jpg',
                                                ext_alt_text: 'A looping animation from the quoted post.',
                                                video_info: {
                                                    aspect_ratio: [1, 1],
                                                    variants: [{
                                                        bitrate: 832000,
                                                        content_type: 'video/mp4',
                                                        url: 'https://video.twimg.com/quoted-gif.mp4',
                                                    }],
                                                },
                                            }] },
                                        },
                                    } },
                                    birdwatch_pivot: {
                                        destinationUrl: 'https://x.com/i/birdwatch/n/123',
                                        subtitle: { text: 'Readers added important context.' },
                                    },
                                    article: { article_results: { result: {
                                        title: 'A full X Article',
                                        preview_text: 'Article preview text',
                                        cover_media: { media_info: {
                                            __typename: 'ApiImage',
                                            original_img_url: 'https://pbs.twimg.com/media/article-cover.jpg',
                                        } },
                                    } } },
                                    views: { count: '1000' },
                                },
                            },
                        },
                    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                }
                throw new Error(`Unexpected request: ${url}`);
            };

            try {
                const response = await twitterHandler.handle(
                    'https://x.com/primary/status/2000000000000000000',
                    env,
                );
                assert.equal(response.success, true);
                assert.equal(response.source, 'first-party');
                assert.equal(response.data?.description, 'The complete long-form note text.');
                assert.deepEqual(response.data?.images, [
                    'https://pbs.twimg.com/media/root-one.jpg',
                    'https://pbs.twimg.com/media/root-two.jpg',
                ]);
                assert.deepEqual(response.data?.mediaDescriptions, [
                    'The first image described by its author.',
                    '',
                ]);
                assert.equal(response.data?.authorVerification, 'organization');
                assert.deepEqual(response.data?.sections?.map((section) => section.kind), [
                    'poll', 'quote', 'community-note', 'article',
                ]);
                const quote = response.data?.sections?.find((section) => section.kind === 'quote');
                assert.deepEqual(quote, {
                    kind: 'quote',
                    title: 'Quoted post',
                    body: 'Quoted post body',
                    url: 'https://x.com/quoted/status/1999999999999999999',
                    authorName: 'Quoted Author',
                    authorHandle: '@quoted',
                    authorUrl: 'https://x.com/quoted',
                    authorAvatar: 'https://pbs.twimg.com/profile_images/quoted.jpg',
                    authorVerification: 'government',
                    images: undefined,
                    video: {
                        url: 'https://video.twimg.com/quoted-gif.mp4',
                        width: 1280,
                        height: 1280,
                        thumbnail: 'https://pbs.twimg.com/media/quoted-gif.jpg',
                        mediaType: 'gif',
                    },
                    mediaDescriptions: ['A looping animation from the quoted post.'],
                });
                assert.match(response.data?.stats || '', /20/);
                assert.doesNotMatch(response.data?.stats || '', /25/);

                const html = generateEmbedHTML(response.data!, 'Discordbot/2.0');
                assert.match(html, /Yes.*75%/s);
                assert.match(html, /Quoted post.*Quoted Author \(@quoted\).*Quoted post body/s);
                assert.match(html, /Readers added important context/);
                assert.match(html, /A full X Article.*Article preview text/s);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'twitterHandler gallery mode keeps media while hiding post text and stats',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async () => new Response(JSON.stringify({
                __typename: 'Tweet',
                id_str: '1234567890',
                text: 'Text hidden in gallery mode',
                user: {
                    name: 'Gallery Author',
                    screen_name: 'gallery',
                    profile_image_url_https: 'https://pbs.twimg.com/profile_images/gallery.jpg',
                },
                created_at: '2026-07-12T00:00:00.000Z',
                favorite_count: 10,
                mediaDetails: [
                    { type: 'photo', media_url_https: 'https://pbs.twimg.com/media/gallery-one.jpg' },
                    { type: 'photo', media_url_https: 'https://pbs.twimg.com/media/gallery-two.jpg' },
                ],
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });

            try {
                const response = await twitterHandler.handle(
                    'https://x.com/gallery/status/1234567890',
                    env,
                    { mode: 'gallery' },
                );
                assert.equal(response.data?.description, '');
                assert.equal(response.data?.stats, undefined);
                assert.deepEqual(response.data?.images, [
                    'https://pbs.twimg.com/media/gallery-one.jpg',
                    'https://pbs.twimg.com/media/gallery-two.jpg',
                ]);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'twitterHandler preserves animated GIF identity and playable media',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async () => new Response(JSON.stringify({
                __typename: 'Tweet',
                id_str: '1234567890',
                text: 'An animated reaction.',
                user: {
                    name: 'GIF Author',
                    screen_name: 'gifauthor',
                    profile_image_url_https: 'https://pbs.twimg.com/profile_images/gifauthor.jpg',
                },
                created_at: '2026-07-12T00:00:00.000Z',
                mediaDetails: [{
                    type: 'animated_gif',
                    media_url_https: 'https://pbs.twimg.com/media/reaction.jpg',
                    video_info: {
                        aspect_ratio: [16, 9],
                        variants: [{
                            bitrate: 832000,
                            content_type: 'video/mp4',
                            url: 'https://video.twimg.com/tweet_video/reaction.mp4?tag=12',
                        }],
                    },
                }],
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });

            try {
                const response = await twitterHandler.handle(
                    'https://x.com/gifauthor/status/1234567890',
                    env,
                );

                assert.equal(response.data?.video?.url, 'https://gif.fxtwitter.com/tweet_video/reaction.gif');
                assert.equal(response.data?.video?.mediaType, 'gif');
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'twitterHandler does not rewrite animated media from untrusted hosts',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async () => new Response(JSON.stringify({
                __typename: 'Tweet',
                id_str: '1234567890',
                text: 'Untrusted media URL.',
                user: { name: 'GIF Author', screen_name: 'gifauthor' },
                mediaDetails: [{
                    type: 'animated_gif',
                    media_url_https: 'https://pbs.twimg.com/media/reaction.jpg',
                    video_info: {
                        aspect_ratio: [1, 1],
                        variants: [{
                            content_type: 'video/mp4',
                            url: 'https://untrusted.example/tweet_video/reaction.mp4',
                        }],
                    },
                }],
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });

            try {
                const response = await twitterHandler.handle(
                    'https://x.com/gifauthor/status/1234567890',
                    env,
                );
                assert.equal(
                    response.data?.video?.url,
                    'https://untrusted.example/tweet_video/reaction.mp4',
                );
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'twitterHandler promotes quote media for shareable links without losing provenance',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async () => new Response(JSON.stringify({
                __typename: 'Tweet',
                id_str: '1234567890',
                text: 'Main post without media.',
                user: {
                    name: 'Primary Author',
                    screen_name: 'primary',
                    profile_image_url_https: 'https://pbs.twimg.com/profile_images/primary.jpg',
                },
                created_at: '2026-07-12T00:00:00.000Z',
                quote: {
                    id_str: '9876543210',
                    text: 'Quoted post with media.',
                    user: {
                        name: 'Quoted Author',
                        screen_name: 'quoted',
                        profile_image_url_https: 'https://pbs.twimg.com/profile_images/quoted.jpg',
                    },
                    mediaDetails: [{
                        type: 'photo',
                        media_url_https: 'https://pbs.twimg.com/media/quoted.jpg',
                    }],
                },
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });

            try {
                const response = await twitterHandler.handle(
                    'https://x.com/primary/status/1234567890',
                    env,
                );
                const quote = response.data?.sections?.find((section) => section.kind === 'quote');

                assert.equal(response.data?.image, 'https://pbs.twimg.com/media/quoted.jpg');
                assert.equal(response.data?.mediaOrigin, 'quote');
                assert.deepEqual(quote?.images, ['https://pbs.twimg.com/media/quoted.jpg']);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: '/api/embed forwards X translation and display options to the handler',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async () => new Response(JSON.stringify({
                __typename: 'Tweet',
                id_str: '1234567890',
                text: 'Text hidden in gallery mode',
                lang: 'en',
                user: {
                    name: 'Gallery Author',
                    screen_name: 'gallery',
                    profile_image_url_https: 'https://pbs.twimg.com/profile_images/gallery.jpg',
                },
                created_at: '2026-07-12T00:00:00.000Z',
                favorite_count: 10,
                mediaDetails: [
                    { type: 'photo', media_url_https: 'https://pbs.twimg.com/media/gallery-one.jpg' },
                    { type: 'photo', media_url_https: 'https://pbs.twimg.com/media/gallery-two.jpg' },
                ],
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });

            try {
                const source = encodeURIComponent('https://x.com/gallery/status/1234567890');
                const response = await app.request(
                    `/api/embed?url=${source}&lang=es&mode=gallery`,
                    {},
                    env,
                );
                const payload = await response.json() as { source?: string; data?: {
                    description?: string;
                    stats?: string;
                    images?: string[];
                } };

                assert.equal(response.status, 200);
                assert.equal(response.headers.get('X-FixEmbed-Cache'), null);
                assert.equal(response.headers.get('Cache-Control'), null);
                assert.equal(payload.source, 'first-party');
                assert.equal(payload.data?.description, '');
                assert.equal(payload.data?.stats, undefined);
                assert.deepEqual(payload.data?.images, [
                    'https://pbs.twimg.com/media/gallery-one.jpg',
                    'https://pbs.twimg.com/media/gallery-two.jpg',
                ]);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: '/api/embed translates non-X post text with Embedded-style source metadata',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async () => new Response(JSON.stringify([{
                data: { children: [{ data: {
                    title: 'FixEmbed のお知らせ',
                    selftext: 'たくさんの返信をありがとうございます。新しい機能を公開しました。',
                    author: 'translation_author',
                    subreddit: 'FixEmbed',
                    permalink: '/r/FixEmbed/comments/translated/post/',
                    url: 'https://www.reddit.com/r/FixEmbed/comments/translated/post/',
                    created_utc: 1783900800,
                    score: 42,
                    num_comments: 5,
                } }] },
            }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
            const translationEnv: Env = {
                ...env,
                AI: {
                    run: async (model: string, input: {
                        text?: string;
                        source_lang?: string;
                        target_lang?: string;
                    }) => {
                        assert.equal(model, '@cf/meta/m2m100-1.2b');
                        assert.equal(input.source_lang, 'ja');
                        assert.equal(input.target_lang, 'en');
                        if (input.text === 'FixEmbed のお知らせ') {
                            return { translated_text: 'FixEmbed announcement' };
                        }
                        assert.equal(input.text, 'たくさんの返信をありがとうございます。新しい機能を公開しました。');
                        return { translated_text: 'Thank you for the many replies. We released a new feature.' };
                    },
                } as unknown as Ai,
            };

            try {
                const sourceUrl = 'https://www.reddit.com/r/FixEmbed/comments/translated/post/';
                const response = await app.request(
                    `/api/embed?url=${encodeURIComponent(sourceUrl)}&lang=en`,
                    {},
                    translationEnv,
                );
                const payload = await response.json() as { data?: {
                    title?: string;
                    description?: string;
                    translation?: {
                        sourceLanguage?: string;
                        sourceLanguageName?: string;
                        targetLanguage?: string;
                        originalUrl?: string;
                    };
                } };

                assert.equal(response.status, 200);
                assert.equal(
                    payload.data?.description,
                    'Thank you for the many replies. We released a new feature.',
                );
                assert.equal(payload.data?.title, 'r/FixEmbed • FixEmbed announcement');
                assert.deepEqual(payload.data?.translation, {
                    sourceLanguage: 'ja',
                    sourceLanguageName: 'Japanese',
                    targetLanguage: 'en',
                    originalUrl: 'https://reddit.com/r/FixEmbed/comments/translated/post/',
                });
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: '/api/embed translates Hindi without treating emoji variation selectors as prose',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const caption = '\u0916\u093e\u0928\u0947 \u0915\u093e \u092e\u0928 \u0939\u094b \u0930\u0939\u093e \u0939\u0948\u263a\ufe0f\ud83d\ude18 Jyoti Thakur '
                + '#orchardlife #orchard #villagelife #village #fyp\u30b7 '
                + '#foryoupage\u30b7 #pahadan #viralnow #pahadivibes #pahadilifestyle #';
            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.includes('/p/HindiCaption/embed/captioned/')) {
                    return new Response([
                        '<span class="UsernameText">jyoti_thakur157</span>',
                        `<div class="Caption">jyoti_thakur157<br /><br />${caption}</div>`,
                        '<script>{"video_url":"https:\\/\\/scontent.example.cdninstagram.com\\/hindi-reel.mp4","display_url":"https:\\/\\/scontent.example.cdninstagram.com\\/hindi-reel.jpg"}</script>',
                    ].join(''), { status: 200 });
                }
                if (url === 'https://scontent.example.cdninstagram.com/hindi-reel.mp4') {
                    return new Response('video-chunk', {
                        status: 206,
                        headers: { 'Content-Type': 'video/mp4' },
                    });
                }
                if (url.includes('vxinstagram.com/reel/HindiCaption')) {
                    return new Response(
                        '<meta property="og:video" content="https://vxinstagram.com/offload/HindiCaption/0.mp4">',
                        { status: 200 },
                    );
                }
                return new Response('', { status: 404 });
            };
            const translationEnv: Env = {
                ...env,
                AI: {
                    run: async (_model: string, input: {
                        text?: string;
                        source_lang?: string;
                        target_lang?: string;
                    }) => {
                        assert.equal(
                            input.text,
                            '\u0916\u093e\u0928\u0947 \u0915\u093e \u092e\u0928 \u0939\u094b \u0930\u0939\u093e \u0939\u0948',
                        );
                        assert.equal(input.source_lang, 'hi');
                        assert.equal(input.target_lang, 'en');
                        return { translated_text: 'I feel like eating' };
                    },
                } as unknown as Ai,
            };

            try {
                const sourceUrl = 'https://www.instagram.com/reel/HindiCaption/';
                const response = await app.request(
                    `/api/embed?url=${encodeURIComponent(sourceUrl)}&lang=en`,
                    {},
                    translationEnv,
                );
                const payload = await response.json() as { data?: {
                    caption?: string;
                    description?: string;
                    translation?: {
                        sourceLanguage?: string;
                        sourceLanguageName?: string;
                        targetLanguage?: string;
                    };
                } };

                assert.equal(response.status, 200);
                assert.equal(
                    payload.data?.caption,
                    'I feel like eating\u263a\ufe0f\ud83d\ude18 Jyoti Thakur '
                        + '#orchardlife #orchard #villagelife #village #fyp\u30b7 '
                        + '#foryoupage\u30b7 #pahadan #viralnow #pahadivibes #pahadilifestyle #',
                );
                assert.equal(payload.data?.description, payload.data?.caption);
                assert.equal(payload.data?.translation?.sourceLanguage, 'hi');
                assert.equal(payload.data?.translation?.sourceLanguageName, 'Hindi');
                assert.equal(payload.data?.translation?.targetLanguage, 'en');
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'shared translation replaces a title-only Reddit post without losing its subreddit',
        run: async () => {
            const translationEnv: Env = {
                ...env,
                AI: {
                    run: async (_model: string, input: { text?: string }) => {
                        assert.equal(input.text, '\u65b0\u3057\u3044\u6a5f\u80fd\u3092\u516c\u958b\u3057\u307e\u3057\u305f');
                        return { translated_text: 'We released a new feature' };
                    },
                } as unknown as Ai,
            };

            const result = await applyRequestedTranslation(
                {
                    success: true,
                    source: 'first-party',
                    data: {
                        title: 'r/FixEmbed \u2022 \u65b0\u3057\u3044\u6a5f\u80fd\u3092\u516c\u958b\u3057\u307e\u3057\u305f',
                        description: '',
                        url: 'https://reddit.com/r/FixEmbed/comments/title_only/post/',
                        siteName: 'FixEmbed \u2022 Reddit',
                        platform: 'reddit',
                    },
                },
                translationEnv,
                { language: 'en' },
            );

            assert.equal(result.data?.title, 'r/FixEmbed \u2022 We released a new feature');
            assert.equal(result.data?.description, '');
            assert.equal(result.data?.translation?.sourceLanguageName, 'Japanese');
        },
    },
    {
        name: 'shared Hindi translation preserves line breaks links hashtags and mentions',
        run: async () => {
            const translatedInputs: string[] = [];
            const caption = '\u0916\u093e\u0928\u0947 \u0915\u093e \u092e\u0928 \u0939\u094b \u0930\u0939\u093e \u0939\u0948\n'
                + '\u092e\u0941\u091d\u0947 \u092f\u0939 \u092a\u0938\u0902\u0926 \u0939\u0948 \u2728\n'
                + '(https://example.com/\u092e\u0947\u0930\u093e) (#food\u092e\u0947\u0930\u093e) '
                + '[#\u092e\u0947\u0930\u093e_\u0939\u0948] [@user\u092e\u0941\u091d\u0947]\n'
                + '#food,\u092e\u0941\u091d\u0947 \u092f\u0939 \u092a\u0938\u0902\u0926 \u0939\u0948\n'
                + '#\u0939\u093f\u0902\u0926\u0940 \u092e\u0941\u091d\u0947 \u092f\u0939 \u092a\u0938\u0902\u0926 \u0939\u0948\n'
                + '\u092e\u0941\u091d\u0947 #\u0939\u093f\u0902\u0926\u0940 \u092a\u0938\u0902\u0926 \u0939\u0948';
            const translationEnv: Env = {
                ...env,
                AI: {
                    run: async (_model: string, input: { text?: string }) => {
                        translatedInputs.push(input.text || '');
                        return {
                            translated_text: input.text?.startsWith('\u0916\u093e\u0928\u0947')
                                ? 'I feel like eating'
                                : input.text === '\u092e\u0941\u091d\u0947'
                                    ? 'I'
                                    : input.text === '\u092a\u0938\u0902\u0926 \u0939\u0948'
                                        ? 'like this'
                                        : 'I like this',
                        };
                    },
                } as unknown as Ai,
            };

            const result = await applyRequestedTranslation(
                {
                    success: true,
                    data: {
                        title: 'Hindi caption',
                        description: caption,
                        caption,
                        url: 'https://www.instagram.com/reel/HindiContext/',
                        siteName: 'FixEmbed \u2022 Instagram',
                        platform: 'instagram',
                        sourceLanguage: 'hi',
                    },
                },
                translationEnv,
                { language: 'en' },
            );

            assert.deepEqual(translatedInputs, [
                '\u0916\u093e\u0928\u0947 \u0915\u093e \u092e\u0928 \u0939\u094b \u0930\u0939\u093e \u0939\u0948',
                '\u092e\u0941\u091d\u0947 \u092f\u0939 \u092a\u0938\u0902\u0926 \u0939\u0948',
                '\u092e\u0941\u091d\u0947 \u092f\u0939 \u092a\u0938\u0902\u0926 \u0939\u0948',
                '\u092e\u0941\u091d\u0947 \u092f\u0939 \u092a\u0938\u0902\u0926 \u0939\u0948',
                '\u092e\u0941\u091d\u0947',
                '\u092a\u0938\u0902\u0926 \u0939\u0948',
            ]);
            assert.equal(
                result.data?.caption,
                'I feel like eating\nI like this \u2728\n'
                    + '(https://example.com/\u092e\u0947\u0930\u093e) (#food\u092e\u0947\u0930\u093e) '
                    + '[#\u092e\u0947\u0930\u093e_\u0939\u0948] [@user\u092e\u0941\u091d\u0947]\n'
                    + '#food,I like this\n#\u0939\u093f\u0902\u0926\u0940 I like this\n'
                    + 'I #\u0939\u093f\u0902\u0926\u0940 like this',
            );
            assert.equal(result.data?.description, result.data?.caption);
        },
    },
    {
        name: 'shared Hindi translation leaves protected-only text untouched',
        run: async () => {
            let aiCalls = 0;
            const caption = '(#food\u092f\u0939) [#\u0939\u0948_\u092e\u0941\u091d\u0947] (@user\u092e\u0941\u091d\u0947) '
                + '[link](https://example.com/\u092e\u0947\u0930\u093e)';
            const translationEnv: Env = {
                ...env,
                AI: {
                    run: async () => {
                        aiCalls += 1;
                        return { translated_text: 'must not be used' };
                    },
                } as unknown as Ai,
            };

            const result = await applyRequestedTranslation(
                {
                    success: true,
                    data: {
                        title: 'Protected Hindi tokens',
                        description: caption,
                        caption,
                        url: 'https://www.instagram.com/reel/HindiTokens/',
                        siteName: 'FixEmbed \u2022 Instagram',
                        platform: 'instagram',
                        sourceLanguage: 'hi',
                    },
                },
                translationEnv,
                { language: 'en' },
            );

            assert.equal(aiCalls, 0);
            assert.equal(result.data?.caption, caption);
            assert.equal(result.data?.description, caption);
            assert.equal(result.data?.translation, undefined);
        },
    },
    {
        name: 'shared translation targets a Twitch title instead of generated context',
        run: async () => {
            const translationEnv: Env = {
                ...env,
                AI: {
                    run: async (_model: string, input: { text?: string }) => {
                        assert.equal(input.text, '\u65b0\u3057\u3044\u914d\u4fe1\u30bf\u30a4\u30c8\u30eb');
                        return { translated_text: 'New stream title' };
                    },
                } as unknown as Ai,
            };

            const result = await applyRequestedTranslation(
                {
                    success: true,
                    data: {
                        title: '\u65b0\u3057\u3044\u914d\u4fe1\u30bf\u30a4\u30c8\u30eb',
                        description: 'Game: Example \u00b7 1:20:00',
                        url: 'https://www.twitch.tv/videos/123',
                        siteName: 'FixEmbed \u2022 Twitch',
                        platform: 'twitch',
                    },
                },
                translationEnv,
                { language: 'en' },
            );

            assert.equal(result.data?.title, 'New stream title');
            assert.equal(result.data?.description, 'Game: Example \u00b7 1:20:00');
        },
    },
    {
        name: 'shared translation distinguishes YouTube video titles from Community Post text',
        run: async () => {
            const translatedInputs: string[] = [];
            const translationEnv: Env = {
                ...env,
                AI: {
                    run: async (_model: string, input: { text?: string }) => {
                        translatedInputs.push(input.text || '');
                        return {
                            translated_text: input.text === '\u65b0\u3057\u3044\u52d5\u753b'
                                ? 'New video'
                                : 'New community update',
                        };
                    },
                } as unknown as Ai,
            };

            const video = await applyRequestedTranslation(
                {
                    success: true,
                    data: {
                        title: '\u65b0\u3057\u3044\u52d5\u753b',
                        description: 'by Example Creator',
                        url: 'https://www.youtube.com/watch?v=abc123',
                        siteName: 'FixEmbed \u2022 YouTube',
                        platform: 'youtube',
                    },
                },
                translationEnv,
                { language: 'en' },
            );
            const communityPost = await applyRequestedTranslation(
                {
                    success: true,
                    data: {
                        title: 'Community post',
                        description: '\u65b0\u3057\u3044\u30b3\u30df\u30e5\u30cb\u30c6\u30a3\u6295\u7a3f',
                        url: 'https://www.youtube.com/post/UgkxExample',
                        siteName: 'FixEmbed \u2022 YouTube',
                        platform: 'youtube',
                    },
                },
                translationEnv,
                { language: 'en' },
            );

            assert.equal(video.data?.title, 'New video');
            assert.equal(video.data?.description, 'by Example Creator');
            assert.equal(communityPost.data?.title, 'Community post');
            assert.equal(communityPost.data?.description, 'New community update');
            assert.deepEqual(translatedInputs, [
                '\u65b0\u3057\u3044\u52d5\u753b',
                '\u65b0\u3057\u3044\u30b3\u30df\u30e5\u30cb\u30c6\u30a3\u6295\u7a3f',
            ]);
        },
    },
    {
        name: 'shared translation preserves X cards when platform translation is unavailable',
        run: async () => {
            let aiCalls = 0;
            const translationEnv: Env = {
                ...env,
                AI: {
                    run: async () => {
                        aiCalls += 1;
                        return { translated_text: 'Workers AI must not translate X posts' };
                    },
                } as unknown as Ai,
            };

            const result = await applyRequestedTranslation(
                {
                    success: true,
                    source: 'fallback',
                    data: {
                        title: '@primary',
                        description: '\u5143\u306e\u6295\u7a3f\u30c6\u30ad\u30b9\u30c8 \u2728',
                        url: 'https://x.com/primary/status/123',
                        siteName: 'FixEmbed \u2022 \ud835\udd4f Twitter',
                        platform: 'twitter',
                        sourceLanguage: 'ja',
                        sections: [{
                            kind: 'quote',
                            title: 'Quoted post',
                            body: '\u5f15\u7528\u3055\u308c\u305f\u6295\u7a3f \u2728\nhttps://example.com/context',
                            url: 'https://x.com/quoted/status/456',
                            authorName: 'Quoted Author',
                            authorHandle: '@quoted',
                            images: ['https://pbs.twimg.com/media/quoted.jpg'],
                        }],
                    },
                },
                translationEnv,
                { language: 'en' },
            );

            assert.equal(result.data?.description, '\u5143\u306e\u6295\u7a3f\u30c6\u30ad\u30b9\u30c8 \u2728');
            assert.equal(result.data?.translation, undefined);
            assert.equal(result.data?.sections?.[0]?.title, 'Quoted post');
            assert.equal(
                result.data?.sections?.[0]?.body,
                '\u5f15\u7528\u3055\u308c\u305f\u6295\u7a3f \u2728\nhttps://example.com/context',
            );
            assert.equal(result.data?.sections?.[0]?.authorName, 'Quoted Author');
            assert.equal(result.data?.sections?.[0]?.authorHandle, '@quoted');
            assert.equal(
                result.data?.sections?.[0]?.url,
                'https://x.com/quoted/status/456',
            );
            assert.deepEqual(
                result.data?.sections?.[0]?.images,
                ['https://pbs.twimg.com/media/quoted.jpg'],
            );
            assert.equal(aiCalls, 0);
        },
    },
    {
        name: '/api/embed preserves the original card when translation is unavailable',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async () => new Response(JSON.stringify([{
                data: { children: [{ data: {
                    title: 'Translation fallback',
                    selftext: 'たくさんの返信をありがとうございます。新しい機能を公開しました。',
                    author: 'fallback_author',
                    subreddit: 'FixEmbed',
                    permalink: '/r/FixEmbed/comments/fallback/post/',
                    url: 'https://www.reddit.com/r/FixEmbed/comments/fallback/post/',
                    created_utc: 1783900800,
                    score: 1,
                    num_comments: 0,
                } }] },
            }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
            const unavailableEnv: Env = {
                ...env,
                AI: {
                    run: async () => {
                        throw new Error('Workers AI unavailable');
                    },
                } as unknown as Ai,
            };

            try {
                const sourceUrl = 'https://www.reddit.com/r/FixEmbed/comments/fallback/post/';
                const response = await app.request(
                    `/api/embed?url=${encodeURIComponent(sourceUrl)}&lang=en`,
                    {},
                    unavailableEnv,
                );
                const payload = await response.json() as { data?: {
                    description?: string;
                    translation?: unknown;
                } };

                assert.equal(response.status, 200);
                assert.equal(
                    payload.data?.description,
                    'たくさんの返信をありがとうございます。新しい機能を公開しました。',
                );
                assert.equal(payload.data?.translation, undefined);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: '/api/embed reuses successful edge entries without mixing render options',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const originalCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
            const entries = new Map<string, Response>();
            const cacheKeys: string[] = [];
            const cacheNames: string[] = [];
            const pendingWrites: Promise<unknown>[] = [];
            let upstreamRequests = 0;
            const cacheKey = (key: Request | string) => typeof key === 'string' ? key : key.url;
            const executionContext = {
                waitUntil(promise: Promise<unknown>) { pendingWrites.push(promise); },
                passThroughOnException() {},
            } as ExecutionContext;

            Object.defineProperty(globalThis, 'caches', {
                configurable: true,
                value: {
                    async open(name: string) {
                        cacheNames.push(name);
                        return {
                            async match(key: Request | string) {
                                const response = entries.get(cacheKey(key));
                                const cached = response?.clone();
                                cached?.headers.set('Cache-Control', 'public, max-age=14400');
                                return cached;
                            },
                            async put(key: Request | string, response: Response) {
                                cacheKeys.push(cacheKey(key));
                                entries.set(cacheKey(key), response.clone());
                            },
                        };
                    },
                },
            });
            globalThis.fetch = async () => {
                upstreamRequests += 1;
                return Response.json({
                    __typename: 'Tweet',
                    id_str: '1234567890',
                    text: 'Cached card',
                    lang: 'en',
                    user: { name: 'Cache Author', screen_name: 'cache_author' },
                    created_at: '2026-07-16T00:00:00.000Z',
                });
            };

            try {
                const cacheEnv = { ...env, ENABLE_CACHE: 'true', CACHE_TTL: '300' };
                const source = encodeURIComponent('https://x.com/cache_author/status/1234567890');
                const first = await app.request(
                    `/api/embed?url=${source}&mode=gallery`, {}, cacheEnv, executionContext,
                );
                await Promise.all(pendingWrites.splice(0));
                const requestsAfterFirst = upstreamRequests;
                const second = await app.request(
                    `/api/embed?url=${source}&mode=gallery`, {}, cacheEnv, executionContext,
                );
                const requestsAfterHit = upstreamRequests;
                const differentMode = await app.request(
                    `/api/embed?url=${source}&mode=mosaic`, {}, cacheEnv, executionContext,
                );
                const translated = await app.request(
                    `/api/embed?url=${source}&mode=gallery&lang=es`, {}, cacheEnv, executionContext,
                );
                const conformance = await app.request(
                    `/api/embed?url=${source}&mode=gallery&_conformance=probe-123`,
                    {},
                    cacheEnv,
                    executionContext,
                );
                await Promise.all(pendingWrites.splice(0));

                assert.equal(first.headers.get('X-FixEmbed-Cache'), 'MISS');
                assert.equal(second.headers.get('X-FixEmbed-Cache'), 'HIT');
                assert.equal(differentMode.headers.get('X-FixEmbed-Cache'), 'MISS');
                assert.equal(translated.headers.get('X-FixEmbed-Cache'), 'MISS');
                assert.equal(conformance.headers.get('X-FixEmbed-Cache'), null);
                assert.equal(first.headers.get('Cache-Control'), 'no-store');
                assert.equal(second.headers.get('Cache-Control'), 'no-store');
                assert.equal(requestsAfterHit, requestsAfterFirst);
                assert.ok(upstreamRequests > requestsAfterHit + 1);
                assert.equal(cacheKeys.length, 3);
                assert.deepEqual(Array.from(new Set(cacheNames)), ['fixembed-embed-api-v22']);
                assert.equal(
                    Array.from(entries.values()).every((entry) => (
                        entry.headers.get('Cache-Control') === 'public, max-age=0, s-maxage=300'
                    )),
                    true,
                );
                assert.equal(cacheKeys.some((key) => key.includes('cache_author')), false);
            } finally {
                globalThis.fetch = originalFetch;
                if (originalCaches) Object.defineProperty(globalThis, 'caches', originalCaches);
                else delete (globalThis as { caches?: unknown }).caches;
            }
        },
    },
    {
        name: 'instagramHandler recovers the poster and decodes the caption when only a poster-less Vx reel survives',
        run: async () => {
            // Production capture (Nov 11): Instagram refused both first-party
            // pages, Vx answered with an offload MP4 and an HTML-escaped caption
            // but no og:image, and Snapsave/kkinstagram were unavailable.
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.includes('instagram.com/p/PosterlessVx/embed/captioned')) return new Response('', { status: 429 });
                if (url === 'https://www.instagram.com/reel/PosterlessVx/') return new Response('', { status: 429 });
                if (url.includes('vxinstagram.com/reel/PosterlessVx')) {
                    return new Response([
                        '<meta property="og:video" content="https://vxinstagram.com/offload/PosterlessVx/0.mp4">',
                        '<meta property="og:description" content="You wouldn&#x2019;t download a car.&#xA;&#xA;#linux">',
                    ].join(''), { status: 200 });
                }
                if (url.includes('kkinstagram.com') || url.includes('snapsave.app')) return new Response('', { status: 503 });
                if (url === 'https://www.instagram.com/p/PosterlessVx/media/?size=l') {
                    return new Response(null, {
                        status: 302,
                        headers: { Location: 'https://scontent-phl2-1.cdninstagram.com/v/poster.jpg?stp=dst-jpg_e15' },
                    });
                }
                throw new Error(`Unexpected request: ${url}`);
            };
            try {
                const response = await instagramHandler.handle('https://www.instagram.com/reel/PosterlessVx/', env);
                assert.equal(response.success, true);
                assert.match(response.data?.video?.url || '', /vxinstagram\.com%2Foffload%2FPosterlessVx/);
                const poster = 'https://scontent-phl2-1.cdninstagram.com/v/poster.jpg?stp=dst-jpg_e15';
                assert.equal(response.data?.video?.thumbnail, poster);
                assert.equal(response.data?.image, poster);
                assert.equal(response.data?.description, 'You wouldn\u2019t download a car.\n\n#linux');
                assert.doesNotMatch(response.data?.caption || '', /&#x/);
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'recoverInstagramPoster only accepts an Instagram CDN redirect and leaves complete cards alone',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const requested: string[] = [];
            const posterless: HandlerResponse = {
                success: true,
                data: { ...instagramCardFixture(), url: 'https://www.instagram.com/reel/Guarded/', images: undefined, image: undefined, video: { url: 'https://fixembed.app/video/instagram?url=x' } },
            };
            try {
                for (const answer of [
                    new Response(null, { status: 302, headers: { Location: 'https://evil.example/poster.jpg' } }),
                    new Response('<html>login</html>', { status: 200 }),
                    new Response('', { status: 429 }),
                ]) {
                    globalThis.fetch = async (input) => { requested.push(String(input)); return answer; };
                    const result = await recoverInstagramPoster(posterless);
                    assert.equal(result.data?.video?.thumbnail, undefined);
                    assert.equal(result.data?.image, undefined);
                }
                assert.deepEqual(new Set(requested), new Set(['https://www.instagram.com/p/Guarded/media/?size=l']));

                requested.length = 0;
                const complete: HandlerResponse = { success: true, data: instagramCardFixture() };
                assert.equal(await recoverInstagramPoster(complete), complete);
                assert.equal(requested.length, 0);
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'prepareEmbedRequest retries a poster-less Instagram card once and keeps the complete answer',
        run: async () => {
            const originalHandle = instagramHandler.handle;
            const answers: HandlerResponse[] = [
                { success: true, source: 'fallback', data: { ...instagramCardFixture(), images: undefined, image: undefined, video: { url: 'https://fixembed.app/video/instagram?url=x' } } },
                { success: true, source: 'first-party', data: instagramCardFixture() },
            ];
            let calls = 0;
            instagramHandler.handle = async () => answers[calls++];
            try {
                const request = prepareEmbedRequest('https://www.instagram.com/p/RetryPoster/');
                const result = await request!.fetch(env);
                assert.equal(calls, 2);
                assert.equal(result.source, 'first-party');
                assert.equal(result.incomplete, undefined);
                assert.equal(result.data?.images?.length, 2);
            } finally { instagramHandler.handle = originalHandle; }
        },
    },
    {
        name: 'prepareEmbedRequest flags a card that stays poster-less and skips retries after a slow first answer',
        run: async () => {
            const originalHandle = instagramHandler.handle;
            const posterless: HandlerResponse = {
                success: true,
                source: 'fallback',
                data: { ...instagramCardFixture(), images: undefined, image: undefined, video: { url: 'https://fixembed.app/video/instagram?url=x' } },
            };
            let calls = 0;
            instagramHandler.handle = async () => { calls += 1; return posterless; };
            try {
                const flagged = await prepareEmbedRequest('https://www.instagram.com/reel/StillPosterless/')!.fetch(env);
                assert.equal(calls, 2);
                assert.equal(flagged.success, true);
                assert.equal(flagged.incomplete, true);

                calls = 0;
                let clock = 0;
                const slow = prepareEmbedRequest(
                    'https://www.instagram.com/reel/SlowPosterless/',
                    undefined,
                    undefined,
                    () => (clock += EMBED_RETRY_WINDOW_MS),
                );
                const slowResult = await slow!.fetch(env);
                assert.equal(calls, 1);
                assert.equal(slowResult.incomplete, true);

                // Complete cards are never retried.
                calls = 0;
                instagramHandler.handle = async () => { calls += 1; return { success: true, data: instagramCardFixture() }; };
                await prepareEmbedRequest('https://www.instagram.com/p/AlreadyComplete/')!.fetch(env);
                assert.equal(calls, 1);
            } finally { instagramHandler.handle = originalHandle; }
        },
    },
    {
        name: 'Discord status hop reuses the card /embed advertised instead of refetching Instagram',
        run: async () => {
            const originalHandle = instagramHandler.handle;
            const originalCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
            const entries = new Map<string, Response>();
            const pendingWrites: Promise<unknown>[] = [];
            const executionContext = {
                waitUntil(promise: Promise<unknown>) { pendingWrites.push(promise); },
                passThroughOnException() {},
            } as ExecutionContext;
            Object.defineProperty(globalThis, 'caches', {
                configurable: true,
                value: {
                    async open() {
                        return {
                            async match(key: Request) { return entries.get(key.url)?.clone(); },
                            async put(key: Request, response: Response) { entries.set(key.url, response.clone()); },
                        };
                    },
                },
            });
            // The first answer is the full carousel. Any second fetch would get a
            // different, media-less answer, as Instagram does intermittently.
            let calls = 0;
            instagramHandler.handle = async () => {
                calls += 1;
                return calls === 1
                    ? { success: true, source: 'first-party', data: instagramCardFixture() }
                    : { success: true, source: 'fallback', data: { ...instagramCardFixture(), images: undefined, image: undefined } };
            };
            clearEmbedMemoryCache();
            try {
                const cacheEnv = { ...env, ENABLE_CACHE: 'true', CACHE_TTL: '300' };
                const discord = { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)' } };
                const source = encodeURIComponent('https://www.instagram.com/p/TwoHopCard/');
                const embed = await app.request(`/embed?url=${source}&v=154&quality=fastest`, discord, cacheEnv, executionContext);
                const html = await embed.text();
                const activity = html.match(/href='https:\/\/fixembed\.app(\/users\/[^']+\/statuses\/(\d+))'/);
                assert.ok(activity, 'Discord card advertises an activity status');

                // Discord asks for the status before waitUntil's cache write lands.
                const status = await app.request(`/api/v1/statuses/${activity[2]}`, discord, cacheEnv, executionContext);
                const body = await status.json() as { media_attachments: Array<{ url: string }> };
                assert.equal(status.status, 200);
                assert.equal(calls, 1);
                assert.deepEqual(body.media_attachments.map((media) => media.url), instagramCardFixture().images);

                // A fresh isolate still finds the card in the edge cache.
                await Promise.all(pendingWrites.splice(0));
                clearEmbedMemoryCache();
                const coldStatus = await app.request(activity[1], discord, cacheEnv, executionContext);
                assert.equal(coldStatus.status, 200);
                assert.equal(calls, 1);
            } finally {
                instagramHandler.handle = originalHandle;
                clearEmbedMemoryCache();
                if (originalCaches) Object.defineProperty(globalThis, 'caches', originalCaches);
                else delete (globalThis as { caches?: unknown }).caches;
            }
        },
    },
    {
        name: 'incomplete Instagram cards are served but never cached on any route',
        run: async () => {
            const originalHandle = instagramHandler.handle;
            const originalCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
            const entries = new Map<string, Response>();
            const pendingWrites: Promise<unknown>[] = [];
            const executionContext = {
                waitUntil(promise: Promise<unknown>) { pendingWrites.push(promise); },
                passThroughOnException() {},
            } as ExecutionContext;
            Object.defineProperty(globalThis, 'caches', {
                configurable: true,
                value: {
                    async open() {
                        return {
                            async match(key: Request) { return entries.get(key.url)?.clone(); },
                            async put(key: Request, response: Response) { entries.set(key.url, response.clone()); },
                        };
                    },
                },
            });
            let calls = 0;
            instagramHandler.handle = async () => {
                calls += 1;
                return {
                    success: true,
                    source: 'fallback',
                    data: { ...instagramCardFixture(), images: undefined, image: undefined, video: { url: 'https://fixembed.app/video/instagram?url=x' } },
                };
            };
            clearEmbedMemoryCache();
            try {
                const cacheEnv = { ...env, ENABLE_CACHE: 'true', CACHE_TTL: '300' };
                const discord = { headers: { 'User-Agent': 'Discordbot/2.0' } };
                const source = encodeURIComponent('https://www.instagram.com/reel/NoPoster/');
                const embed = await app.request(`/embed?url=${source}`, discord, cacheEnv, executionContext);
                const api = await app.request(`/api/embed?url=${source}`, {}, cacheEnv, executionContext);
                await Promise.all(pendingWrites.splice(0));
                const again = await app.request(`/embed?url=${source}`, discord, cacheEnv, executionContext);

                assert.equal(embed.status, 200);
                assert.equal(api.status, 200);
                assert.equal(api.headers.get('X-FixEmbed-Cache'), null);
                assert.equal(again.status, 200);
                assert.equal(entries.size, 0);
                // Each request gets its own first attempt plus one retry.
                assert.equal(calls, 6);
            } finally {
                instagramHandler.handle = originalHandle;
                clearEmbedMemoryCache();
                if (originalCaches) Object.defineProperty(globalThis, 'caches', originalCaches);
                else delete (globalThis as { caches?: unknown }).caches;
            }
        },
    },
    {
        name: 'generateEmbedHTML flattens Instagram caption titles to one visible line',
        run: () => {
            const html = generateEmbedHTML({
                ...instagramCardFixture(),
                title: 'Reiko in Caramel Forest \u{1F970}\u2063\u2063\n\u2063\u2063\nI enjoy posing dolls',
            }, 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)');
            const title = html.match(/<meta property="og:title" content="([^"]*)">/)?.[1];
            assert.equal(title, 'Reiko in Caramel Forest \u{1F970} I enjoy posing dolls');
            assert.doesNotMatch(html.match(/twitter:title" content="([^"]*)"/)?.[1] || '', /[\n\u2063]/);
        },
    },
    {
        name: '/api/embed never caches failed card builds',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const originalCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
            const entries = new Map<string, Response>();
            const pendingWrites: Promise<unknown>[] = [];
            let upstreamRequests = 0;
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
                            async match(key: Request | string) {
                                return entries.get(cacheKey(key))?.clone();
                            },
                            async put(key: Request | string, response: Response) {
                                entries.set(cacheKey(key), response.clone());
                            },
                        };
                    },
                },
            });
            globalThis.fetch = async () => {
                upstreamRequests += 1;
                return new Response('unavailable', { status: 503 });
            };

            try {
                const cacheEnv = { ...env, ENABLE_CACHE: 'true', CACHE_TTL: '300' };
                const source = encodeURIComponent('https://x.com/cache_failure/status/1234567890');
                const first = await app.request(`/api/embed?url=${source}`, {}, cacheEnv, executionContext);
                await Promise.all(pendingWrites.splice(0));
                const requestsAfterFirst = upstreamRequests;
                const second = await app.request(`/api/embed?url=${source}`, {}, cacheEnv, executionContext);

                assert.equal(first.status, 500);
                assert.equal(second.status, 500);
                assert.ok(upstreamRequests > requestsAfterFirst);
                assert.equal(entries.size, 0);
            } finally {
                globalThis.fetch = originalFetch;
                if (originalCaches) Object.defineProperty(globalThis, 'caches', originalCaches);
                else delete (globalThis as { caches?: unknown }).caches;
            }
        },
    },
    {
        name: 'generateEmbedHTML advertises a compact numeric X activity status',
        run: () => {
            const html = generateEmbedHTML({
                title: '@gallery',
                description: 'A gallery',
                url: 'https://x.com/gallery/status/123',
                siteName: 'FixEmbed • X',
                authorName: 'Gallery Author',
                authorHandle: '@gallery',
                images: [
                    'https://pbs.twimg.com/media/one.jpg',
                    'https://pbs.twimg.com/media/two.jpg',
                ],
                platform: 'twitter',
                mode: 'mosaic',
            }, 'Discordbot/2.0');

            assert.match(html, /href='https:\/\/fixembed\.app\/users\/gallery\/statuses\/\d+' rel='alternate' type='application\/activity\+json'/);
            const encoded = html.match(/\/users\/gallery\/statuses\/(\d+)/)?.[1];
            assert.ok(encoded);
            assert.match(encoded, /^\d+$/);
            assert.ok(encoded.length < 100);
        },
    },
    {
        name: 'ActivityPub preserves multiline X formatting without HTML injection',
        run: () => {
            assert.equal(
                formatActivityContent('Opening paragraph\n\n1. First item\n2. Second & <unsafe>'),
                '<p>Opening paragraph<br><br>1. First item<br>2. Second &amp; &lt;unsafe&gt;</p>',
            );
            assert.equal(
                formatActivityContent('Post body', '💬 12 & counting'),
                '<p>Post body<br><br><strong>💬 12 &amp; counting</strong></p>',
            );
        },
    },
    {
        name: 'Discord X videos use the author-first ActivityPub card hierarchy',
        run: async () => {
            const html = generateEmbedHTML({
                title: '@author',
                description: 'Opening paragraph\n\nClosing paragraph',
                url: 'https://x.com/author/status/123',
                siteName: 'FixEmbed • 𝕏 Twitter',
                authorName: 'Author Name',
                authorHandle: '@author',
                authorUrl: 'https://x.com/author',
                authorAvatar: 'https://pbs.twimg.com/profile_images/author.jpg',
                timestamp: 'Thu Jul 09 16:20:00 +0000 2026',
                stats: '💬 12 🔁 34 ❤️ 56 👁 789',
                video: {
                    url: 'https://video.twimg.com/post.mp4',
                    thumbnail: 'https://pbs.twimg.com/post.jpg',
                    width: 1280,
                    height: 720,
                },
                platform: 'twitter',
            }, 'Discordbot/2.0');

            assert.match(html, /<meta name="twitter:card" content="player">/);
            assert.doesNotMatch(html, /property="og:video/);
            assert.match(html, /<meta property="og:title" content="Author Name \(@author\)">/);
            assert.match(
                html,
                /<link rel="apple-touch-icon" href="https:\/\/raw\.githubusercontent\.com\/kenhendricks00\/FixEmbed\/main\/assets\/logo\.png">/,
            );
            assert.match(html, /href='https:\/\/fixembed\.app\/users\/author\/statuses\/\d+' rel='alternate' type='application\/activity\+json'/);

            const encoded = html.match(/\/users\/author\/statuses\/(\d+)/)?.[1];
            assert.ok(encoded);
            assert.match(encoded, /^\d+$/);
            assert.ok(encoded.length < 100);

            const originalFetch = globalThis.fetch;
            globalThis.fetch = async () => new Response(JSON.stringify({
                __typename: 'Tweet',
                id_str: '123',
                text: 'Opening paragraph\n\nClosing paragraph',
                user: {
                    name: 'Author Name',
                    screen_name: 'author',
                    profile_image_url_https: 'https://pbs.twimg.com/profile_images/author.jpg',
                },
                created_at: 'Thu Jul 09 16:20:00 +0000 2026',
                conversation_count: 12,
                retweet_count: 34,
                favorite_count: 56,
                view_count_info: { count: '789' },
                mediaDetails: [{
                    type: 'video',
                    media_url_https: 'https://pbs.twimg.com/post.jpg',
                    video_info: {
                        aspect_ratio: [16, 9],
                        variants: [{
                            bitrate: 2176000,
                            content_type: 'video/mp4',
                            url: 'https://video.twimg.com/post.mp4',
                        }],
                    },
                }],
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });

            try {
            const activityResponse = await app.request('/api/v1/statuses/' + encoded, {}, env);
            assert.equal(activityResponse.status, 200);
            assert.match(activityResponse.headers.get('content-type') || '', /^application\/json/);
            const activity = await activityResponse.json() as any;
            assert.equal(activity.summary, undefined);
            assert.equal(
                activity.content,
                '<p>Opening paragraph<br><br>Closing paragraph<br><br><strong>💬 12 🔁 34 ❤️ 56 👁 789</strong></p>',
            );
            assert.equal(activity.created_at, '2026-07-09T16:20:00.000Z');
            assert.equal(activity.application.name, 'FixEmbed • 𝕏 Twitter');
            assert.equal(activity.account.display_name, 'Author Name');
            assert.equal(activity.account.username, 'author');
            assert.equal(activity.account.url, 'https://x.com/author');
            assert.equal(activity.account.avatar, 'https://pbs.twimg.com/profile_images/author.jpg');
            assert.equal(activity.media_attachments[0].type, 'video');
            assert.equal(activity.media_attachments[0].url, 'https://video.twimg.com/post.mp4');
            assert.equal(activity.media_attachments[0].preview_url, 'https://pbs.twimg.com/post.jpg');
            assert.equal(activity.media_attachments[0].meta.original.width, 1280);
            assert.equal(activity.media_attachments[0].meta.original.height, 720);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'generateEmbedHTML keeps long X activity discovery URLs compact',
        run: () => {
            const description = `Paragraph one\n\n${'Long post content. '.repeat(90)}\n\n1. Final item`;
            assert.ok(description.length > 1000);

            const html = generateEmbedHTML({
                title: '@author',
                description,
                url: 'https://x.com/author/status/123',
                siteName: 'FixEmbed • X',
                platform: 'twitter',
            }, 'Discordbot/2.0');
            const encoded = html.match(/\/users\/twitter\/statuses\/(\d+)/)?.[1];
            assert.ok(encoded);
            assert.match(encoded, /^\d+$/);
            assert.ok(encoded.length < 100);
        },
    },
    {
        name: 'Discord uses the branded creator-first activity card where Activity media is reliable',
        run: () => {
            const samples = [
                ['twitter', 'https://x.com/creator/status/123'],
                ['reddit', 'https://www.reddit.com/r/example/comments/abc123/example/'],
                ['threads', 'https://www.threads.net/@creator/post/example'],
                ['pixiv', 'https://www.pixiv.net/artworks/123'],
                ['bluesky', 'https://bsky.app/profile/creator.test/post/example'],
                ['youtube', 'https://www.youtube.com/watch?v=example'],
                ['bilibili', 'https://www.bilibili.com/video/BV1example'],
            ] as const;

            for (const [platform, url] of samples) {
                const html = generateEmbedHTML({
                    title: 'A polished post',
                    description: 'Platform content',
                    url,
                    siteName: 'FixEmbed • ' + platform,
                    authorName: 'Creator',
                    authorHandle: '@creator',
                    authorUrl: 'https://example.com/creator',
                    authorAvatar: 'https://example.com/avatar.jpg',
                    stats: '💬 12 ❤️ 34',
                    image: 'https://example.com/media.jpg',
                    platform,
                }, 'Discordbot/2.0');

                assert.match(
                    html,
                    /href='https:\/\/fixembed\.app\/users\/creator\/statuses\/\d+' rel='alternate' type='application\/activity\+json'/,
                    platform,
                );
                assert.match(
                    html,
                    /<link rel="apple-touch-icon" href="https:\/\/raw\.githubusercontent\.com\/kenhendricks00\/FixEmbed\/main\/assets\/logo\.png">/,
                    platform,
                );
                if (platform !== 'twitter') {
                    assert.doesNotMatch(html, /property="og:image"/, platform);
                    assert.doesNotMatch(html, /property="og:video"/, platform);
                }
            }
        },
    },
    {
        name: 'Discord Instagram reels without a poster keep the native Open Graph video card',
        run: () => {
            const html = generateEmbedHTML({
                title: 'A reel caption',
                description: 'Creator caption',
                url: 'https://www.instagram.com/reel/DaneAqzR3eV/',
                siteName: 'FixEmbed • Instagram',
                authorName: 'Creator',
                authorHandle: '@creator',
                stats: '💬 133',
                video: {
                    url: 'https://fixembed.app/video/instagram?url=https%3A%2F%2Fexample.com%2Freel.mp4',
                    width: 720,
                    height: 1280,
                },
                platform: 'instagram',
            }, 'Discordbot/2.0');

            assert.match(html, /property="og:type" content="video\.other"/);
            assert.match(html, /property="og:video"/);
            assert.doesNotMatch(html, /application\/activity\+json/);
        },
    },
    {
        name: 'Discord Instagram reels with a poster use the author-first Activity card',
        run: () => {
            const sourceUrl = 'https://www.instagram.com/reel/PreviewReel/';
            const html = generateEmbedHTML({
                title: 'A reel caption',
                description: '',
                url: sourceUrl,
                siteName: 'FixEmbed • Instagram',
                authorName: 'Creator',
                authorHandle: '@creator',
                authorAvatar: 'https://scontent.example/avatar.jpg',
                stats: '💬 12 ❤️ 34',
                video: {
                    url: 'https://fixembed.app/video/instagram?url=https%3A%2F%2Fexample.com%2Freel.mp4',
                    thumbnail: 'https://example.com/reel.jpg',
                    width: 720,
                    height: 1280,
                },
                platform: 'instagram',
            }, 'Discordbot/2.0');

            assert.match(
                html,
                /href='https:\/\/fixembed\.app\/users\/creator\/statuses\/\d+' rel='alternate' type='application\/activity\+json'/,
            );
            assert.doesNotMatch(html, /property="og:video"/);
            assert.doesNotMatch(html, /property="og:image"/);
            assert.match(html, /provider=FixEmbed\+%E2%80%A2\+Instagram/);
            assert.match(
                html,
                /<link rel="apple-touch-icon" href="https:\/\/raw\.githubusercontent\.com\/kenhendricks00\/FixEmbed\/main\/assets\/logo\.png">/,
            );
        },
    },
    {
        name: 'Instagram Activity cards use the plain username as the display name',
        run: async () => {
            const sourceUrl = 'https://www.instagram.com/reel/PreviewReel/';
            const html = generateEmbedHTML({
                title: 'Actual reel caption @cota',
                description: '',
                url: sourceUrl,
                siteName: 'FixEmbed • Instagram',
                authorName: 'creator',
                authorHandle: '@creator',
                authorUrl: 'https://www.instagram.com/creator/',
                authorAvatar: 'https://scontent.example/avatar.jpg',
                stats: '💬 12',
                image: 'https://scontent.example/reel.jpg',
                video: {
                    url: 'https://scontent.example.cdninstagram.com/reel.mp4',
                    thumbnail: 'https://scontent.example/reel.jpg',
                    width: 720,
                    height: 1280,
                },
                platform: 'instagram',
            }, 'Discordbot/2.0');
            const encoded = html.match(/\/users\/creator\/statuses\/(\d+)/)?.[1];
            assert.ok(encoded);

            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.includes('instagram.com/p/PreviewReel/embed/captioned')) {
                    return new Response([
                        '<a class="Avatar"><img src="https://scontent.example/avatar.jpg" alt="creator" /></a>',
                        '<span class="UsernameText">creator</span>',
                        '<div class="Caption">creator<br /><br />Actual reel caption</div>',
                        '<script>window.__data={"username":"creator","video_url":"https://scontent.example.cdninstagram.com/reel.mp4",',
                        '"thumbnail_src":"https://scontent.example/reel.jpg","comment_count":12};</script>',
                    ].join(''), { status: 200 });
                }
                if (url === 'https://scontent.example.cdninstagram.com/reel.mp4') {
                    return new Response('video-chunk', {
                        status: 206,
                        headers: { 'Content-Type': 'video/mp4' },
                    });
                }
                if (url.includes('vxinstagram.com/reel/PreviewReel')) {
                    return new Response(
                        '<meta property="og:video" content="https://vxinstagram.com/offload/PreviewReel/0.mp4">',
                        { status: 200 },
                    );
                }
                return new Response('', { status: 404 });
            };

            try {
                const response = await app.request('/api/v1/statuses/' + encoded, {}, env);
                assert.equal(response.status, 200);
                const activity = await response.json() as any;
                assert.equal(activity.account.display_name, 'creator');
                assert.equal(activity.account.username, 'creator');
                assert.equal(activity.account.acct, 'creator');
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'Discord X animated GIF activity exposes a real looping GIF image',
        run: async () => {
            const sourceUrl = 'https://x.com/gifauthor/status/1234567890';
            const encoded = encodeActivitySource(sourceUrl);
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async () => new Response(JSON.stringify({
                __typename: 'Tweet',
                id_str: '1234567890',
                text: 'An animated reaction',
                user: { name: 'GIF Author', screen_name: 'gifauthor' },
                mediaDetails: [{
                    type: 'animated_gif',
                    media_url_https: 'https://pbs.twimg.com/reaction.jpg',
                    video_info: {
                        aspect_ratio: [1, 1],
                        variants: [{
                            content_type: 'video/mp4',
                            url: 'https://video.twimg.com/tweet_video/reaction.mp4',
                        }],
                    },
                }],
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            try {
                const response = await app.request('/api/v1/statuses/' + encoded, {}, env);
                assert.equal(response.status, 200);
                const activity = await response.json() as any;
                assert.equal(activity.media_attachments[0].type, 'image');
                assert.equal(activity.media_attachments[0].url, 'https://gif.fxtwitter.com/tweet_video/reaction.gif');
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'Mastodon activity API rebuilds a branded non-X image card',
        run: async () => {
            const html = generateEmbedHTML({
                title: '@creator.test',
                description: 'A Bluesky post',
                url: 'https://bsky.app/profile/creator.test/post/abc123',
                siteName: 'FixEmbed • Bluesky',
                authorName: '@creator.test',
                authorAvatar: 'https://cdn.bsky.app/avatar.jpg',
                image: 'https://cdn.bsky.app/image.jpg',
                platform: 'bluesky',
            }, 'Discordbot/2.0');
            const encoded = html.match(/\/users\/creator_test\/statuses\/(\d+)/)?.[1];
            assert.ok(encoded);

            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.includes('resolveHandle')) {
                    return new Response(JSON.stringify({ did: 'did:plc:creator' }), { status: 200 });
                }
                if (url.includes('getPostThread')) {
                    return new Response(JSON.stringify({
                        thread: {
                            post: {
                                author: {
                                    did: 'did:plc:creator',
                                    handle: 'creator.test',
                                    avatar: 'https://cdn.bsky.app/avatar.jpg',
                                },
                                record: {
                                    text: 'A Bluesky post',
                                    createdAt: '2026-07-12T20:00:00.000Z',
                                },
                                embed: {
                                    images: [{
                                        fullsize: 'https://cdn.bsky.app/image.jpg',
                                        thumb: 'https://cdn.bsky.app/thumb.jpg',
                                    }],
                                },
                                likeCount: 34,
                                repostCount: 5,
                                replyCount: 12,
                            },
                        },
                    }), { status: 200 });
                }
                throw new Error('Unexpected request: ' + url);
            };

            try {
                const response = await app.request('/api/v1/statuses/' + encoded, {}, env);
                assert.equal(response.status, 200);
                const activity = await response.json() as any;
                assert.equal(activity.account.display_name, '@creator.test');
                assert.equal(activity.account.avatar, 'https://cdn.bsky.app/avatar.jpg');
                assert.equal(activity.content, '<p><strong>💬 12 🔁 5 ❤️ 34</strong><br><br>A Bluesky post</p>');
                assert.equal(activity.created_at, '2026-07-12T20:00:00.000Z');
                assert.equal(activity.application.name, 'FixEmbed • 🦋 Bluesky');
                assert.equal(activity.media_attachments[0].type, 'image');
                assert.equal(activity.media_attachments[0].url, 'https://cdn.bsky.app/image.jpg');
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'Mastodon activity API rejects malformed and oversized status tokens',
        run: async () => {
            const malformed = await app.request('/api/v1/statuses/99abc', {}, env);
            assert.equal(malformed.status, 400);

            const oversized = await app.request('/api/v1/statuses/99' + '001'.repeat(1400), {}, env);
            assert.equal(oversized.status, 400);
        },
    },
    {
        name: 'Mastodon activity API uses branded identity when a creator is unavailable',
        run: async () => {
            const html = generateEmbedHTML({
                title: 'Bilibili Video',
                description: '',
                url: 'https://www.bilibili.com/video/BV1example',
                siteName: 'FixEmbed • 📺 Bilibili',
                image: 'https://i.example.com/cover.jpg',
                platform: 'bilibili',
            }, 'Discordbot/2.0');
            const encoded = html.match(/\/users\/bilibili\/statuses\/(\d+)/)?.[1];
            assert.ok(encoded);

            const originalFetch = globalThis.fetch;
            globalThis.fetch = async () => new Response(JSON.stringify({
                code: 0,
                data: {
                    title: 'Bilibili Video',
                    desc: '',
                    pic: '//i.example.com/cover.jpg',
                    owner: { name: 'fixembed' },
                },
            }), { status: 200 });

            try {
                const response = await app.request('/api/v1/statuses/' + encoded, {}, env);
                assert.equal(response.status, 200);
                const activity = await response.json() as any;
                assert.equal(activity.account.display_name, 'FixEmbed • 📺 Bilibili');
                assert.equal(activity.account.username, 'bilibili');
                assert.equal(
                    activity.account.avatar,
                    'https://raw.githubusercontent.com/kenhendricks00/FixEmbed/main/assets/logo.png',
                );
                assert.equal(activity.media_attachments[0].url, 'https://i.example.com/cover.jpg');
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'twitterHandler builds a FixEmbed payload from FxTwitter when first-party sources fail',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.startsWith('https://api.fxtwitter.com/')) {
                    return Response.json({
                        code: 200,
                        message: 'OK',
                        tweet: {
                            url: 'https://x.com/kuriimu0203/status/2022261416439525543',
                            id: '2022261416439525543',
                            text: 'Fallback post text',
                            translation: {
                                text: 'Texto traducido',
                                source_lang: 'en',
                                target_lang: 'es',
                            },
                            author: {
                                name: 'Kuriimu',
                                screen_name: 'kuriimu0203',
                                avatar_url: 'https://pbs.twimg.com/profile_images/avatar_normal.jpg',
                                verification: {
                                    verified: true,
                                    type: 'individual',
                                },
                            },
                            replies: 12,
                            retweets: 34,
                            likes: 56,
                            views: 789,
                            created_at: 'Fri Feb 13 10:47:48 +0000 2026',
                            media: {
                                photos: [{
                                    type: 'photo',
                                    url: 'https://pbs.twimg.com/media/photo.jpg?name=orig',
                                    width: 1511,
                                    height: 2048,
                                }],
                                videos: [{
                                    type: 'gif',
                                    url: 'https://video.twimg.com/video.mp4',
                                    thumbnail_url: 'https://pbs.twimg.com/media/video.jpg',
                                    width: 1280,
                                    height: 720,
                                }],
                            },
                            poll: {
                                choices: [
                                    { label: 'Yes', count: 75, percentage: 75 },
                                    { label: 'No', count: 25, percentage: 25 },
                                ],
                                total_votes: 100,
                                ends_at: '2026-07-14T00:00:00Z',
                                time_left_en: 'Final results',
                            },
                            quote: {
                                id: '1999999999999999999',
                                url: 'https://x.com/quoted/status/1999999999999999999',
                                text: 'Fallback quoted post',
                                translation: {
                                    text: 'Traduction incorrecte',
                                    source_lang: 'en',
                                    target_lang: 'fr',
                                },
                                author: {
                                    name: 'Quoted Author',
                                    screen_name: 'quoted',
                                    avatar_url: 'https://pbs.twimg.com/profile_images/quoted_normal.jpg',
                                    verification: {
                                        verified: true,
                                        type: 'organization',
                                    },
                                },
                                media: {
                                    photos: [{
                                        type: 'photo',
                                        url: 'https://pbs.twimg.com/media/quoted.jpg',
                                        width: 1200,
                                        height: 800,
                                    }],
                                },
                            },
                        },
                    });
                }
                return new Response('upstream unavailable', { status: 503 });
            };

            try {
                const source = encodeURIComponent(
                    'https://x.com/kuriimu0203/status/2022261416439525543',
                );
                const response = await app.request(`/api/embed?url=${source}&lang=es`, {}, env);
                const body = await response.json() as any;

                assert.equal(response.status, 200);
                assert.equal(body.success, true);
                assert.equal(body.source, 'fallback');
                assert.equal(body.data.authorHandle, '@kuriimu0203');
                assert.equal(body.data.authorVerification, 'premium');
                assert.equal(
                    body.data.authorAvatar,
                    'https://pbs.twimg.com/profile_images/avatar.jpg',
                );
                assert.equal(body.data.description, 'Texto traducido');
                assert.deepEqual(body.data.translation, {
                    sourceLanguage: 'en',
                    sourceLanguageName: 'English',
                    targetLanguage: 'es',
                    originalUrl: 'https://x.com/kuriimu0203/status/2022261416439525543',
                });
                assert.equal(body.data.image, 'https://pbs.twimg.com/media/video.jpg');
                assert.deepEqual(body.data.images, ['https://pbs.twimg.com/media/photo.jpg?name=orig']);
                assert.equal(body.data.video.url, 'https://video.twimg.com/video.mp4');
                assert.equal(body.data.video.mediaType, 'gif');
                assert.deepEqual(body.data.sections.map((section: any) => section.kind), ['poll', 'quote']);
                assert.equal(body.data.sections[1].authorVerification, 'organization');
                assert.equal(body.data.sections[1].body, 'Fallback quoted post');
                assert.deepEqual(body.data.sections[1].images, ['https://pbs.twimg.com/media/quoted.jpg']);
                assert.match(body.data.stats, /56/);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: '/embed preserves translation when Discord rebuilds the Activity card',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.includes('resolveHandle')) {
                    return Response.json({ did: 'did:plc:translated' });
                }
                if (url.includes('getPostThread')) {
                    return Response.json({
                        thread: {
                            post: {
                                author: {
                                    did: 'did:plc:translated',
                                    handle: 'translated.test',
                                    avatar: 'https://cdn.bsky.app/translated-avatar.jpg',
                                },
                                record: {
                                    text: '\u65b0\u3057\u3044\u6a5f\u80fd\u3092\u516c\u958b\u3057\u307e\u3057\u305f',
                                    createdAt: '2026-07-19T12:00:00.000Z',
                                },
                                likeCount: 3,
                            },
                        },
                    });
                }
                throw new Error('Unexpected request: ' + url);
            };
            const translationEnv: Env = {
                ...env,
                AI: {
                    run: async (_model: string, input: {
                        text?: string;
                        source_lang?: string;
                        target_lang?: string;
                    }) => {
                        assert.equal(input.text, '\u65b0\u3057\u3044\u6a5f\u80fd\u3092\u516c\u958b\u3057\u307e\u3057\u305f');
                        assert.equal(input.source_lang, 'ja');
                        assert.equal(input.target_lang, 'en');
                        return { translated_text: 'We released a new feature' };
                    },
                } as unknown as Ai,
            };

            try {
                const sourceUrl = 'https://bsky.app/profile/translated.test/post/abc123';
                const embedResponse = await app.request(
                    `/embed?url=${encodeURIComponent(sourceUrl)}&lang=en`,
                    { headers: { 'User-Agent': 'Discordbot/2.0' } },
                    translationEnv,
                );
                const html = await embedResponse.text();
                const encoded = html.match(/\/users\/translated_test\/statuses\/(\d+)/)?.[1];
                assert.ok(encoded);

                const activityResponse = await app.request(
                    '/api/v1/statuses/' + encoded,
                    {},
                    translationEnv,
                );
                const activity = await activityResponse.json() as any;

                assert.equal(activityResponse.status, 200);
                assert.match(activity.content, /We released a new feature/);
                assert.doesNotMatch(activity.content, /\u65b0\u3057\u3044\u6a5f\u80fd/);
                assert.equal(
                    activity.application.name,
                    'Translated from Japanese',
                );
                assert.equal(activity.application.website, sourceUrl);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'twitterHandler uses FxTwitter only when the first-party request fails',
        run: async () => {
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async () => new Response('upstream unavailable', { status: 503 });

            try {
                const response = await twitterHandler.handle('https://x.com/openai/status/1234567890', env);

                assert.equal(response.success, false);
                assert.equal(response.source, 'fallback');
                assert.equal(response.redirect, 'https://fxtwitter.com/openai/status/1234567890');
                assert.match(response.error || '', /Twitter API error: 503/);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'twitterHandler reports invalid URLs cleanly',
        run: async () => {
            const response = await twitterHandler.handle('https://x.com/openai/likes', env);

            assert.equal(response.success, false);
            assert.equal(response.error, 'Invalid Twitter URL');
            assert.equal(response.redirect, undefined);
        },
    },
    {
        name: 'status probes mark successful external recovery as degraded fallback operation',
        run: () => {
            const assessment = assessProbeResult({ success: true, source: 'fallback' }, 120);
            assert.equal(assessment.status, 'degraded');
            assert.equal(assessment.mode, 'fallback');
            assert.match(assessment.notice || '', /emergency fallback/i);
        },
    },
    {
        name: 'Top.gg webhook rejects an invalid signature without calling Discord',
        run: async () => {
            const originalFetch = globalThis.fetch;
            let discordCalled = false;
            globalThis.fetch = async () => {
                discordCalled = true;
                return new Response(null, { status: 204 });
            };
            try {
                const response = await handleTopGgWebhook(new Request('https://fixembed.app/webhooks/topgg', {
                    method: 'POST',
                    headers: { 'x-topgg-signature': 't=1,v1=bad' },
                    body: '{}',
                }), {
                    ...env,
                    TOPGG_WEBHOOK_SECRET: 'whs_test',
                    DISCORD_BOT_TOKEN: 'discord-test-token',
                    FIXEMBED_GUILD_ID: '1195810157112852540',
                    FIXEMBED_VOTER_ROLE_ID: '123456789012345678',
                    TOPGG_BOT_ID: '1173820242305224764',
                });
                assert.equal(response.status, 401);
                assert.equal(discordCalled, false);
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'Top.gg vote webhook grants the configured Discord voter role',
        run: async () => {
            const payload = JSON.stringify({
                type: 'vote.create',
                data: {
                    id: '123456789012345678',
                    project: { type: 'bot', platform: 'discord', platform_id: '1173820242305224764' },
                    user: { platform_id: '222222222222222222', name: 'Voter' },
                },
            });
            const timestamp = Math.floor(Date.now() / 1000);
            const signature = await topGgSignature(payload, 'whs_test', timestamp);
            const originalFetch = globalThis.fetch;
            globalThis.fetch = async (input, init) => {
                assert.equal(String(input), 'https://discord.com/api/v10/guilds/1195810157112852540/members/222222222222222222/roles/123456789012345678');
                assert.equal(init?.method, 'PUT');
                assert.equal(new Headers(init?.headers).get('Authorization'), 'Bot discord-test-token');
                return new Response(null, { status: 204 });
            };
            try {
                const response = await handleTopGgWebhook(new Request('https://fixembed.app/webhooks/topgg', {
                    method: 'POST',
                    headers: { 'x-topgg-signature': signature },
                    body: payload,
                }), {
                    ...env,
                    TOPGG_WEBHOOK_SECRET: 'whs_test',
                    DISCORD_BOT_TOKEN: 'discord-test-token',
                    FIXEMBED_GUILD_ID: '1195810157112852540',
                    FIXEMBED_VOTER_ROLE_ID: '123456789012345678',
                    TOPGG_BOT_ID: '1173820242305224764',
                });
                assert.equal(response.status, 204);
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'Top.gg test webhook validates without granting a Discord role',
        run: async () => {
            const payload = JSON.stringify({
                type: 'webhook.test',
                data: {
                    project: { type: 'bot', platform: 'discord', platform_id: '1173820242305224764' },
                    user: { platform_id: '222222222222222222', name: 'Tester' },
                },
            });
            const timestamp = Math.floor(Date.now() / 1000);
            const signature = await topGgSignature(payload, 'whs_test', timestamp);
            const originalFetch = globalThis.fetch;
            let discordCalled = false;
            globalThis.fetch = async () => {
                discordCalled = true;
                return new Response(null, { status: 204 });
            };
            try {
                const response = await handleTopGgWebhook(new Request('https://fixembed.app/webhooks/topgg', {
                    method: 'POST',
                    headers: { 'x-topgg-signature': signature },
                    body: payload,
                }), {
                    ...env,
                    TOPGG_WEBHOOK_SECRET: 'whs_test',
                    DISCORD_BOT_TOKEN: 'discord-test-token',
                    FIXEMBED_GUILD_ID: '1195810157112852540',
                    FIXEMBED_VOTER_ROLE_ID: '123456789012345678',
                    TOPGG_BOT_ID: '1173820242305224764',
                });
                assert.equal(response.status, 204);
                assert.equal(discordCalled, false);
            } finally { globalThis.fetch = originalFetch; }
        },
    },
    {
        name: 'status report cache reuses a recent verified refresh',
        run: async () => {
            let now = 1_000;
            let refreshes = 0;
            const cache = new StatusReportCache<{ revision: number }>({
                freshTtlMs: 60_000,
                staleTtlMs: 900_000,
                now: () => now,
            });

            const first = await cache.get(async () => ({ revision: ++refreshes }));
            now += 59_999;
            const second = await cache.get(async () => ({ revision: ++refreshes }));

            assert.deepEqual(first, {
                value: { revision: 1 },
                state: 'miss',
                stale: false,
            });
            assert.deepEqual(second, {
                value: { revision: 1 },
                state: 'hit',
                stale: false,
            });
            assert.equal(refreshes, 1);
        },
    },
    {
        name: 'twitterHandler preserves the original FxTwitter card when translation recovery fails',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const fxRequests: string[] = [];
            globalThis.fetch = async (input) => {
                const url = String(input);
                if (url.startsWith('https://api.fxtwitter.com/')) {
                    fxRequests.push(url);
                    if (url.endsWith('/en')) {
                        return new Response('translation unavailable', { status: 503 });
                    }
                    return Response.json({
                        code: 200,
                        tweet: {
                            id: '1234567890',
                            text: 'Original fallback post',
                            author: {
                                name: 'Fallback Author',
                                screen_name: 'fallback',
                                avatar_url: 'https://pbs.twimg.com/profile_images/fallback_normal.jpg',
                            },
                        },
                    });
                }
                return new Response('upstream unavailable', { status: 503 });
            };

            try {
                const response = await twitterHandler.handle(
                    'https://x.com/fallback/status/1234567890',
                    env,
                    { language: 'en' },
                );

                assert.equal(response.success, true);
                assert.equal(response.data?.description, 'Original fallback post');
                assert.equal(response.data?.translation, undefined);
                assert.deepEqual(fxRequests, [
                    'https://api.fxtwitter.com/fallback/status/1234567890/en',
                    'https://api.fxtwitter.com/fallback/status/1234567890',
                ]);
            } finally {
                globalThis.fetch = originalFetch;
            }
        },
    },
    {
        name: 'status report cache coalesces concurrent upstream refreshes',
        run: async () => {
            let finishRefresh!: (value: { revision: number }) => void;
            let refreshes = 0;
            const cache = new StatusReportCache<{ revision: number }>();
            const refresh = () => {
                refreshes += 1;
                return new Promise<{ revision: number }>((resolve) => {
                    finishRefresh = resolve;
                });
            };

            const first = cache.get(refresh);
            const second = cache.get(refresh);
            finishRefresh({ revision: 1 });

            assert.deepEqual(await first, {
                value: { revision: 1 },
                state: 'miss',
                stale: false,
            });
            assert.deepEqual(await second, {
                value: { revision: 1 },
                state: 'coalesced',
                stale: false,
            });
            assert.equal(refreshes, 1);
        },
    },
    {
        name: 'status report cache serves recent verified data after refresh failure',
        run: async () => {
            let now = 1_000;
            const cache = new StatusReportCache<{ revision: number }>({
                freshTtlMs: 60_000,
                staleTtlMs: 900_000,
                now: () => now,
            });
            await cache.get(async () => ({ revision: 1 }));
            now += 60_001;

            const recovered = await cache.get(() => {
                throw new Error('upstream unavailable');
            });

            assert.deepEqual(recovered, {
                value: { revision: 1 },
                state: 'stale',
                stale: true,
            });
            now += 900_000;
            await assert.rejects(
                cache.get(async () => { throw new Error('still unavailable'); }),
                /still unavailable/,
            );
        },
    },
    {
        name: 'status probe deadline bounds a handler that never settles',
        run: async () => {
            await assert.rejects(
                withStatusProbeDeadline(new Promise(() => {}), 5),
                StatusProbeTimeoutError,
            );
        },
    },
    {
        name: '/api/status reuses one verified probe fan-out within the refresh window',
        run: async () => {
            const originalFetch = globalThis.fetch;
            const originalProbes = STATUS_PROBES.splice(0);
            let upstreamRequests = 0;
            STATUS_PROBES.push({
                platform: 'Twitter/X',
                sampleUrl: 'https://x.com/status_cache/status/1234567890',
            });
            globalThis.fetch = async () => {
                upstreamRequests += 1;
                return Response.json({
                    __typename: 'Tweet',
                    id_str: '1234567890',
                    text: 'Status cache health sample',
                    lang: 'en',
                    user: { name: 'Status Cache', screen_name: 'status_cache' },
                    created_at: '2026-07-16T00:00:00.000Z',
                });
            };

            try {
                const first = await app.request('/api/status', {}, env);
                const requestsAfterFirst = upstreamRequests;
                const second = await app.request('/api/status', {}, env);
                const secondPayload = await second.json() as { stale?: boolean };

                assert.equal(first.status, 200);
                assert.equal(first.headers.get('X-FixEmbed-Status-Cache'), 'MISS');
                assert.equal(second.headers.get('X-FixEmbed-Status-Cache'), 'HIT');
                assert.equal(second.headers.get('Cache-Control'), 'no-store');
                assert.equal(secondPayload.stale, false);
                assert.equal(upstreamRequests, requestsAfterFirst);
            } finally {
                globalThis.fetch = originalFetch;
                STATUS_PROBES.splice(0, STATUS_PROBES.length, ...originalProbes);
            }
        },
    },
    {
        name: 'status probes cover every handler and exercise representative platform samples',
        run: () => {
            assert.equal(STATUS_PROBES.length, 13);
            assert.equal(
                new Set(STATUS_PROBES.map((probe) => probe.platform)).size,
                STATUS_PROBES.length,
            );
            for (const probe of STATUS_PROBES) {
                assert.ok(findHandler(probe.sampleUrl), probe.platform);
            }
            const youtube = STATUS_PROBES.find((probe) => probe.platform === 'YouTube');
            assert.match(youtube?.sampleUrl || '', /youtube\.com\/post\//);
            const instagram = STATUS_PROBES.find((probe) => probe.platform === 'Instagram');
            assert.equal(
                instagram?.sampleUrl,
                'https://www.instagram.com/reel/DaneAqzR3eV/',
            );
            const threads = STATUS_PROBES.find((probe) => probe.platform === 'Threads');
            assert.equal(
                threads?.sampleUrl,
                'https://www.threads.com/@threads/post/DDKltrOTjJl',
            );
            const deviantart = STATUS_PROBES.find((probe) => probe.platform === 'DeviantArt');
            assert.match(deviantart?.sampleUrl || '', /deviantart\.com\/.+\/art\//);
        },
    },
    {
        name: 'status probes identify emergency redirects as degraded fallback operation',
        run: () => {
            const assessment = assessProbeResult({
                success: false,
                source: 'fallback',
                redirect: 'https://fxtwitter.com/openai/status/1234567890',
                error: 'Twitter API error: 503',
            }, 120);

            assert.equal(assessment.status, 'degraded');
            assert.equal(assessment.mode, 'fallback');
            assert.match(assessment.notice || '', /emergency fallback/i);
            assert.equal(assessment.responseCode, 302);
        },
    },
    {
        name: 'status probes identify successful native handlers as first-party',
        run: () => {
            const assessment = assessProbeResult({
                success: true,
                source: 'first-party',
            }, 120);

            assert.equal(assessment.status, 'operational');
            assert.equal(assessment.mode, 'first-party');
            assert.equal(assessment.notice, null);
        },
    },
    {
        name: 'status probes flag successful placeholder cards as degraded',
        run: () => {
            const assessment = assessProbeResult({
                success: true,
                source: 'first-party',
                data: {
                    title: 'Thread',
                    description: '',
                },
            }, 120);

            assert.equal(assessment.status, 'degraded');
            assert.equal(assessment.mode, 'first-party');
            assert.match(assessment.notice || '', /basic link card/i);
            assert.equal(assessment.responseCode, 200);
        },
    },
    {
        name: 'status probes downgrade stale sample content errors to degraded',
        run: () => {
            const assessment = assessProbeResult({
                success: false,
                error: 'HTTP 404: Not Found',
            }, 180);

            assert.equal(assessment.status, 'degraded');
            assert.equal(assessment.mode, 'unavailable');
            assert.equal(assessment.notice, 'HTTP 404: Not Found');
            assert.equal(assessment.responseCode, 424);
        },
    },
    {
        name: 'install redirects accept only bounded contexts and sources',
        run: async () => {
            assert.equal(parseInstallContext('user'), 'user');
            assert.equal(parseInstallContext('server'), 'server');
            assert.equal(parseInstallContext('admin'), null);
            assert.equal(parseInstallSource('home-hero'), 'home-hero');
            assert.equal(parseInstallSource('raw-user-input'), null);

            const userResponse = await app.request('/install/user/home-hero', {}, env);
            assert.equal(userResponse.status, 302);
            assert.equal(userResponse.headers.get('location'), discordInstallUrl('user'));

            const serverResponse = await app.request('/install/server/home-hero', {}, env);
            assert.equal(serverResponse.status, 302);
            assert.equal(serverResponse.headers.get('location'), discordInstallUrl('server'));
            assert.equal(
                new URL(serverResponse.headers.get('location') || '').searchParams.get('scope'),
                'bot applications.commands',
            );
            assert.equal(
                new URL(serverResponse.headers.get('location') || '').searchParams.get('permissions'),
                '274878295040',
            );

            assert.equal((await app.request('/install/admin/home-hero', {}, env)).status, 404);
            assert.equal((await app.request('/install/user/unbounded', {}, env)).status, 404);
        },
    },
    {
        name: 'homepage makes account install primary and server install secondary',
        run: () => {
            assert.match(indexHtml, /href="\/install\/user\/home-hero"[^>]*>Install to My Account</);
            assert.match(indexHtml, /href="\/install\/server\/home-hero"[^>]*>Add to Server</);
            assert.match(indexHtml, /Use FixEmbed anywhere/i);
            assert.match(privacyHtml, /fixed install-source label/i);
            assert.doesNotMatch(privacyHtml, /user IDs?[^<]*install-source/i);
        },
    },
    {
        name: 'platform landing pages provide focused install paths and metadata',
        run: async () => {
            const expectations = [
                ['twitter', 'X / Twitter', 'quoted posts'],
                ['instagram', 'Instagram', 'Reels'],
                ['reddit', 'Reddit', 'subreddit'],
            ] as const;

            for (const [slug, platformName, capability] of expectations) {
                const html = platformLandingHtml(slug);
                assert.match(html, new RegExp(`<title>[^<]*${platformName.replace(' / ', ' \\/ ')}[^<]*<\\/title>`, 'i'));
                assert.match(html, new RegExp(capability, 'i'));
                assert.match(html, new RegExp(`/install/user/${slug}-landing`));
                assert.match(html, new RegExp(`/install/server/${slug}-landing`));

                const response = await app.request(`/${slug}`, {}, env);
                assert.equal(response.status, 200);
                assert.match(await response.text(), new RegExp(platformName.replace(' / ', ' \\/ '), 'i'));
            }
        },
    },
    {
        name: 'public website advertises every supported platform and card safety',
        run: () => {
            assert.match(indexHtml, /<h3>YouTube<\/h3>/);
            assert.match(indexHtml, /YouTube community posts/i);
            assert.match(docsHtml, /YouTube Community Posts/);
            assert.match(docsHtml, /youtube\.com\/post/);
            assert.match(indexHtml, /<h3>Pinterest<\/h3>/);
            assert.match(indexHtml, /full-size images and playable video/i);
            assert.match(docsHtml, /Pinterest Pins/);
            assert.match(docsHtml, /pin\.it/);
            assert.match(indexHtml, /<h3>TikTok<\/h3>/);
            assert.match(indexHtml, /<h3>Tumblr<\/h3>/);
            assert.match(indexHtml, /<h3>Twitch<\/h3>/);
            assert.match(indexHtml, /<h3>DeviantArt<\/h3>/);
            assert.match(indexHtml, /public deviations and Sta\.sh/i);
            assert.match(
                indexHtml,
                /independent server controls and channel overrides/i,
            );
            assert.match(
                indexHtml,
                /NSFW channels default to showing both/i,
            );
            assert.match(docsHtml, /TikTok Videos/);
            assert.match(docsHtml, /Tumblr Posts/);
            assert.match(docsHtml, /DeviantArt Deviations/);
            assert.match(docsHtml, /sta\.sh/);
            assert.match(docsHtml, /Twitch Clips, VODs, and Channels/);
            assert.match(
                docsHtml,
                /Translation requests work across every supported platform/,
            );
        },
    },
    {
        name: 'every public page offers AGPL source and credits the creator',
        run: () => {
            const publicPages = [
                indexHtml,
                tosHtml,
                privacyHtml,
                docsHtml,
                supportHtml,
                statusHtml,
                platformLandingHtml('twitter'),
                platformLandingHtml('instagram'),
                platformLandingHtml('reddit'),
            ];

            for (const page of publicPages) {
                assert.match(page, /Source \(AGPL-3\.0\)/);
                assert.match(page, /Kenneth Hendricks/);
            }
        },
    },
    {
        name: 'fallback acknowledgements use a responsive accessible directory',
        run: () => {
            assert.match(indexHtml, /class="credits-intro"/);
            assert.match(indexHtml, /class="credit-name">FxTwitter/);
            assert.match(indexHtml, /class="credit-purpose">X metadata fallback/);
            assert.match(indexHtml, /class="credit-name">FxTikTok/);
            assert.match(indexHtml, /class="credit-purpose">Emergency TikTok media fallback/);
            assert.match(indexHtml, /class="credits-note"/);
            assert.match(indexHtml, /rel="noopener noreferrer"/);
            assert.match(stylesCss, /grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
            assert.match(stylesCss, /\.credit-link:focus-visible/);
        },
    },
    {
        name: 'status dashboard labels live checks without claiming synthetic uptime history',
        run: () => {
            assert.match(statusHtml, /Current latency/);
            assert.match(statusHtml, /first-party rendering checks/i);
            assert.doesNotMatch(statusHtml, /Uptime 24h|Uptime 7d|Uptime 30d/);
        },
    },
];

async function main() {
    let passed = 0;

    for (const testCase of tests) {
        try {
            await testCase.run();
            passed += 1;
            console.log(`PASS ${testCase.name}`);
        } catch (error) {
            console.error(`FAIL ${testCase.name}`);
            console.error(error);
            process.exitCode = 1;
        }
    }

    console.log(`\n${passed}/${tests.length} tests passed`);

    if (passed !== tests.length) {
        process.exitCode = 1;
    }
}

await main();
