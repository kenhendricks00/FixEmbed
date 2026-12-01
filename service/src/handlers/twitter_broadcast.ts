/**
 * FixEmbed Service - X live broadcast handler
 *
 * X serves full public metadata for `/i/broadcasts/<id>` to link-preview
 * crawlers (host, title, state, view count, start time, a signed thumbnail).
 * The handler reads those tags and renders them as a regular X card. The HLS
 * stream X advertises is never offered as video because Discord cannot play
 * HLS inline, so the live thumbnail is the card's large image.
 */

import type { Env, HandlerOptions, HandlerResponse, PlatformHandler } from '../types.ts';
import {
    fetchWithTimeout,
    parseTwitterBroadcastUrl,
    TWITTER_BROADCAST_PATTERN,
    truncateText,
} from '../utils/fetch.ts';
import { formatDuration, formatStats, getBrandedSiteName, platformColors } from '../utils/embed.ts';
import { highResolutionTwitterAvatar, twitterVerificationBadge } from './twitter.ts';

/** X shows preview-crawler metadata to Discord's user agent without a login. */
const PREVIEW_USER_AGENT = 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)';

/** Live and scheduled cards change minute to minute (thumbnail, views, state). */
export const LIVE_BROADCAST_CACHE_TTL_SECONDS = 60;

/** Thumbnail hosts X uses for broadcast stills. Anything else is dropped. */
const THUMBNAIL_HOST = /(?:^|\.)(?:pscp\.tv|periscope\.tv|twimg\.com)$/i;

export type BroadcastState = 'RUNNING' | 'ENDED' | 'NOT_STARTED' | string;

export interface TwitterBroadcastMetadata {
    id: string;
    title: string;
    displayName: string;
    username: string;
    state?: BroadcastState;
    views?: number;
    startedAt?: string;
    endedAt?: string;
    thumbnail?: string;
}

function decodeHtmlEntities(value: string): string {
    return value
        .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, decimal: string) => String.fromCodePoint(Number(decimal)))
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}

/** Collect `<meta name|property=... content=...>` pairs in either attribute order. */
export function readMetaTags(html: string): Map<string, string> {
    const tags = new Map<string, string>();
    for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
        const key = tag.match(/\b(?:name|property)\s*=\s*"([^"]*)"/i)?.[1]?.toLowerCase();
        const content = tag.match(/\bcontent\s*=\s*"([^"]*)"/i)?.[1];
        if (!key || content === undefined || tags.has(key)) continue;
        tags.set(key, decodeHtmlEntities(content).trim());
    }
    return tags;
}

function epochMillisToIso(value?: string): string | undefined {
    if (!value || !/^\d{10,16}$/.test(value)) return undefined;
    const date = new Date(Number(value));
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function isoOrUndefined(value?: string): string | undefined {
    if (!value) return undefined;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function safeThumbnail(value?: string): string | undefined {
    if (!value) return undefined;
    try {
        const url = new URL(value);
        return url.protocol === 'https:' && THUMBNAIL_HOST.test(url.hostname) ? url.toString() : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Read broadcast metadata from X's crawler page. Returns undefined when the
 * page is not the requested broadcast (X answers unknown IDs with a 404 page).
 */
export function parseTwitterBroadcastHtml(
    html: string,
    broadcastId: string,
): TwitterBroadcastMetadata | undefined {
    const tags = readMetaTags(html);
    const pageId = tags.get('twitter:text:broadcast_id');
    if (pageId !== broadcastId) return undefined;

    const username = (
        tags.get('twitter:text:broadcaster_username')
        || tags.get('twitter:creator')
        || ''
    ).replace(/^@/, '');
    const displayName = tags.get('twitter:text:broadcaster_display_name') || tags.get('og:title') || username;
    if (!username || !/^\w{1,50}$/.test(username)) return undefined;

    const viewsLabel = tags.get('twitter:label2')?.toLowerCase();
    const viewsText = viewsLabel === 'views' ? tags.get('twitter:data2') : undefined;
    const views = viewsText && /^[\d,.\s]+$/.test(viewsText)
        ? Number(viewsText.replace(/[^\d]/g, ''))
        : undefined;

    return {
        id: broadcastId,
        title: tags.get('twitter:text:broadcast_title') || tags.get('og:description') || '',
        displayName,
        username,
        state: tags.get('twitter:string:broadcast_state')?.toUpperCase() || undefined,
        views: Number.isFinite(views) ? views : undefined,
        startedAt: epochMillisToIso(tags.get('twitter:string:broadcast_start_time'))
            || isoOrUndefined(tags.get('video:release_date')),
        endedAt: epochMillisToIso(tags.get('twitter:string:broadcast_end_time')),
        thumbnail: safeThumbnail(tags.get('twitter:image:broadcast_thumbnail'))
            || safeThumbnail(tags.get('og:image'))
            || safeThumbnail(tags.get('twitter:image')),
    };
}

/** One line under the broadcast title that says whether it is live. */
export function broadcastStatusLine(metadata: TwitterBroadcastMetadata): string {
    if (metadata.state === 'RUNNING') return '🔴 LIVE now on X';
    if (metadata.state === 'NOT_STARTED') return '🕒 Scheduled live broadcast';
    if (metadata.state === 'ENDED' || metadata.state === 'TIMED_OUT') {
        const start = metadata.startedAt ? Date.parse(metadata.startedAt) : NaN;
        const end = metadata.endedAt ? Date.parse(metadata.endedAt) : NaN;
        const seconds = Math.round((end - start) / 1000);
        return Number.isFinite(seconds) && seconds > 0
            ? `⏹️ Live broadcast ended · ${formatDuration(seconds)}`
            : '⏹️ Live broadcast ended';
    }
    return '📡 X live broadcast';
}

function siteNameExtra(state?: BroadcastState): string {
    if (state === 'RUNNING') return '🔴 LIVE';
    if (state === 'NOT_STARTED') return 'Scheduled';
    if (state === 'ENDED' || state === 'TIMED_OUT') return 'Broadcast ended';
    return 'Broadcast';
}

interface FxTwitterUser {
    screen_name?: string;
    avatar_url?: string;
    verification?: { verified?: boolean; type?: string };
}

/**
 * X's own profile page gives preview crawlers the avatar as `og:image`. It is
 * the reliable source; FxTwitter's user API intermittently answers 404 for
 * real accounts (December 2026), so it is only asked for the verification badge.
 */
async function fetchBroadcasterAvatar(username: string): Promise<string | undefined> {
    try {
        const response = await fetchWithTimeout(`https://x.com/${encodeURIComponent(username)}`, {
            headers: {
                'User-Agent': PREVIEW_USER_AGENT,
                'Accept': 'text/html,application/xhtml+xml',
                'Accept-Language': 'en-US,en;q=0.9',
            },
        }, 2500);
        if (!response.ok) return undefined;
        return safeAvatar(readMetaTags(await response.text()).get('og:image'));
    } catch {
        return undefined;
    }
}

function safeAvatar(value?: string): string | undefined {
    if (!value) return undefined;
    try {
        const url = new URL(value);
        return url.protocol === 'https:'
            && url.hostname.toLowerCase() === 'pbs.twimg.com'
            && url.pathname.startsWith('/profile_images/')
            ? highResolutionTwitterAvatar(url.toString())
            : undefined;
    } catch {
        return undefined;
    }
}

/** Avatar and badge are optional extras; the card renders without them. */
async function fetchBroadcasterProfile(username: string): Promise<FxTwitterUser | undefined> {
    try {
        const response = await fetchWithTimeout(
            `https://api.fxtwitter.com/${encodeURIComponent(username)}`,
            {
                headers: {
                    'Accept': 'application/json',
                    'User-Agent': 'FixEmbed/1.4 (+https://fixembed.app)',
                },
            },
            2500,
        );
        if (!response.ok) return undefined;
        const body = await response.json() as { code?: number; user?: FxTwitterUser | null };
        const user = body.code === 200 ? body.user : undefined;
        return user?.screen_name?.toLowerCase() === username.toLowerCase() ? user : undefined;
    } catch {
        return undefined;
    }
}

export async function fetchTwitterBroadcast(
    broadcastId: string,
    options: HandlerOptions = {},
): Promise<HandlerResponse> {
    const canonicalUrl = `https://x.com/i/broadcasts/${broadcastId}`;
    const notFound = (error: string): HandlerResponse => ({
        success: false,
        redirect: canonicalUrl,
        error,
    });

    let html: string;
    try {
        const response = await fetchWithTimeout(canonicalUrl, {
            headers: {
                'User-Agent': PREVIEW_USER_AGENT,
                'Accept': 'text/html,application/xhtml+xml',
                'Accept-Language': 'en-US,en;q=0.9',
            },
        }, 5000);
        if (!response.ok) return notFound(`X broadcast page error: ${response.status}`);
        html = await response.text();
    } catch (error) {
        return notFound(error instanceof Error ? error.message : 'Failed to fetch broadcast');
    }

    const metadata = parseTwitterBroadcastHtml(html, broadcastId);
    if (!metadata) return notFound('Broadcast not found');

    const [avatar, profile] = await Promise.all([
        fetchBroadcasterAvatar(metadata.username),
        fetchBroadcasterProfile(metadata.username),
    ]);
    const galleryMode = options.mode === 'gallery';
    const live = metadata.state === 'RUNNING' || metadata.state === 'NOT_STARTED';
    const description = [
        truncateText(metadata.title, 3000),
        broadcastStatusLine(metadata),
    ].filter(Boolean).join('\n\n');

    return {
        success: true,
        source: 'first-party',
        ...(live ? { cacheTtlSeconds: LIVE_BROADCAST_CACHE_TTL_SECONDS } : {}),
        data: {
            title: `@${metadata.username}`,
            description: galleryMode ? '' : description,
            url: canonicalUrl,
            siteName: getBrandedSiteName('twitter', siteNameExtra(metadata.state)),
            authorName: metadata.displayName,
            authorHandle: `@${metadata.username}`,
            authorUrl: `https://x.com/${metadata.username}`,
            authorAvatar: avatar || safeAvatar(profile?.avatar_url),
            authorVerification: twitterVerificationBadge(profile),
            image: metadata.thumbnail,
            ...(metadata.thumbnail && metadata.title
                ? { mediaDescriptions: [truncateText(metadata.title, 1024)] }
                : {}),
            color: platformColors.twitter,
            platform: 'twitter',
            timestamp: metadata.startedAt,
            stats: galleryMode ? undefined : formatStats({ views: metadata.views }),
            sections: [],
            mode: options.mode,
        },
    };
}

export const twitterBroadcastHandler: PlatformHandler = {
    name: 'twitter',
    patterns: [TWITTER_BROADCAST_PATTERN],

    async handle(url: string, _env: Env, options: HandlerOptions = {}): Promise<HandlerResponse> {
        const parsed = parseTwitterBroadcastUrl(url);
        if (!parsed) return { success: false, error: 'Invalid X broadcast URL' };
        return fetchTwitterBroadcast(parsed.broadcastId, options);
    },
};
