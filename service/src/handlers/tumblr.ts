/**
 * FixEmbed Service - Tumblr Handler
 * Reads bounded public permalink metadata and Tumblr's JSON-LD post identity.
 */

import type { Env, HandlerResponse, PlatformHandler, VideoEmbed } from '../types.ts';
import { decodeHtmlEntities, fetchWithTimeout, truncateText } from '../utils/fetch.ts';
import { getBrandedSiteName, platformColors } from '../utils/embed.ts';

const MAX_TUMBLR_HTML_BYTES = 1_500_000;
const TUMBLR_MEDIA_SUFFIXES = ['media.tumblr.com', 'assets.tumblr.com'];

type TumblrPostUrl = {
    canonical: string;
    blog: string;
    postId: string;
};

type JsonLdAuthor = {
    name?: unknown;
    url?: unknown;
    image?: unknown;
};

type TumblrJsonLd = {
    '@type'?: unknown;
    datePublished?: unknown;
    articleBody?: unknown;
    image?: unknown;
    keywords?: unknown;
    author?: JsonLdAuthor;
};

function parseTumblrPostUrl(raw: string): TumblrPostUrl | null {
    try {
        const url = new URL(raw);
        if (url.protocol !== 'https:') return null;
        const host = url.hostname.toLowerCase();
        const path = url.pathname.split('/').filter(Boolean);
        if (host === 'www.tumblr.com' && path.length >= 2 && /^[\w-]+$/.test(path[0]) && /^\d+$/.test(path[1])) {
            const slug = path[2] ? `/${path[2]}` : '';
            return {
                canonical: `https://${path[0]}.tumblr.com/post/${path[1]}${slug}`,
                blog: path[0],
                postId: path[1],
            };
        }
        const match = host.match(/^([\w-]+)\.tumblr\.com$/);
        if (match && path[0]?.toLowerCase() === 'post' && /^\d+$/.test(path[1] || '')) {
            const slug = path[2] ? `/${path[2]}` : '';
            return {
                canonical: `https://${match[1]}.tumblr.com/post/${path[1]}${slug}`,
                blog: match[1],
                postId: path[1],
            };
        }
    } catch {
        // Invalid user input.
    }
    return null;
}

function isTrustedTumblrUrl(raw: string): boolean {
    try {
        const url = new URL(raw);
        return url.protocol === 'https:' && !url.username && !url.password && !url.port && (
            url.hostname.toLowerCase() === 'www.tumblr.com'
            || /^[\w-]+\.tumblr\.com$/i.test(url.hostname)
        );
    } catch {
        return false;
    }
}

async function readTextLimited(response: Response): Promise<string> {
    const declared = Number.parseInt(response.headers.get('Content-Length') || '', 10);
    if (Number.isFinite(declared) && declared > MAX_TUMBLR_HTML_BYTES) {
        throw new Error('Tumblr response too large');
    }
    if (!response.body) return '';
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let total = 0;
    let html = '';
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_TUMBLR_HTML_BYTES) {
            await reader.cancel();
            throw new Error('Tumblr response too large');
        }
        html += decoder.decode(value, { stream: true });
    }
    return html + decoder.decode();
}

async function fetchTumblrHtml(canonical: string): Promise<{ html: string; canonical: string }> {
    let current = canonical;
    for (let redirects = 0; redirects <= 3; redirects += 1) {
        if (!isTrustedTumblrUrl(current)) throw new Error('Unsafe Tumblr redirect');
        const response = await fetchWithTimeout(current, {
            redirect: 'manual',
            headers: {
                'Accept': 'text/html,application/xhtml+xml',
                'User-Agent': 'Mozilla/5.0 (compatible; FixEmbed/1.0; +https://fixembed.app)',
            },
        }, 6_000);
        if (response.status >= 300 && response.status < 400) {
            const location = response.headers.get('Location');
            if (!location || redirects === 3) throw new Error('Unsafe Tumblr redirect');
            current = new URL(location, current).toString();
            continue;
        }
        if (!response.ok) throw new Error(`Tumblr returned ${response.status}`);
        return { html: await readTextLimited(response), canonical: current };
    }
    throw new Error('Tumblr metadata unavailable');
}

function metaContent(html: string, key: string): string {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const pattern of [
        new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']*)["'][^>]*>`, 'i'),
        new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${escaped}["'][^>]*>`, 'i'),
    ]) {
        const value = html.match(pattern)?.[1];
        if (value !== undefined) return decodeHtmlEntities(value).trim();
    }
    return '';
}

function tumblrJsonLd(html: string): TumblrJsonLd | undefined {
    for (const match of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
        try {
            const parsed = JSON.parse(match[1]) as TumblrJsonLd | TumblrJsonLd[];
            const candidates = Array.isArray(parsed) ? parsed : [parsed];
            const post = candidates.find((item) => item?.['@type'] === 'SocialMediaPosting');
            if (post) return post;
        } catch {
            // Continue past invalid or unrelated JSON-LD blocks.
        }
    }
    return undefined;
}

function jsonLdImage(author: JsonLdAuthor | undefined): string | undefined {
    const image = author?.image;
    const raw = typeof image === 'string'
        ? image
        : image && typeof image === 'object' && 'url' in image
            ? (image as { url?: unknown }).url
            : undefined;
    return trustedTumblrMedia(raw);
}

function jsonLdPostImage(value: unknown): string | undefined {
    const raw = typeof value === 'string'
        ? value
        : value && typeof value === 'object' && 'url' in value
            ? (value as { url?: unknown }).url
            : undefined;
    return trustedTumblrMedia(raw);
}

function trustedTumblrMedia(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    try {
        const url = new URL(decodeHtmlEntities(value));
        const host = url.hostname.toLowerCase();
        if (
            url.protocol === 'https:'
            && !url.username && !url.password && !url.port
            && TUMBLR_MEDIA_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))
        ) {
            return url.toString();
        }
    } catch {
        // Ignore malformed page metadata.
    }
    return undefined;
}

function tumblrVideo(html: string, canonical: string, requested: TumblrPostUrl): VideoEmbed | undefined {
    const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1]
        ?.replace(/<script\b[^>]*>[\s\S]*?<\/script>|<!--[\s\S]*?-->/gi, '');
    if (!head || metaContent(head, 'og:video:type').toLowerCase() !== 'video/mp4') return;
    for (const permalink of [canonical, metaContent(head, 'og:url')]) {
        const post = parseTumblrPostUrl(permalink);
        if (post?.postId !== requested.postId || post.blog.toLowerCase() !== requested.blog.toLowerCase()) return;
    }

    // Tumblr serves MP4 renditions with the original .mov suffix.
    const url = trustedTumblrMedia(metaContent(head, 'og:video'));
    if (!url) return;
    const media = new URL(url);
    if (!/(^|\.)media\.tumblr\.com$/.test(media.hostname) || !/\.(mp4|mov)$/i.test(media.pathname)) return;
    const poster = trustedTumblrMedia(metaContent(head, 'og:image'));
    const dimension = (key: string) => {
        const value = Number(metaContent(head, key));
        return Number.isSafeInteger(value) && value > 0 && value <= 16384 ? value : 0;
    };
    return {
        url,
        width: dimension('og:video:width'),
        height: dimension('og:video:height'),
        thumbnail: poster && /\.(jpe?g|png|webp|gif)$/i.test(new URL(poster).pathname) ? poster : undefined,
    };
}

function tumblrPostFragment(html: string): string {
    const start = html.search(
        /<(?:article|div)\b[^>]*class=["'][^"']*\bpost\b[^"']*["'][^>]*>/i,
    );
    if (start < 0) return '';
    const tail = html.slice(start);
    const end = tail.search(
        /<div\b[^>]*class=["'][^"']*\b(?:info|post-info|post-footer)\b[^"']*["'][^>]*>/i,
    );
    return end > 0 ? tail.slice(0, end) : tail.slice(0, 500_000);
}

function tumblrImages(post: string, jsonLd: TumblrJsonLd | undefined): string[] {
    const largeUrls = [...post.matchAll(/<a\b[^>]*data-big-photo=["']([^"']+)["']/gi)]
        .map((match) => trustedTumblrMedia(match[1]))
        .filter((url): url is string => Boolean(url));
    const imageMarkup = post.replace(/<video\b[^>]*>[\s\S]*?<\/video>/gi, '');
    const inlineUrls = [...imageMarkup.matchAll(/<(?:img|source)\b[^>]*(?:data-orig-src|data-src|src)=["']([^"']+)["']/gi)]
        .map((match) => trustedTumblrMedia(match[1]))
        .filter((url): url is string => Boolean(url));
    const urls = largeUrls.length ? largeUrls : inlineUrls;
    const fallback = jsonLdPostImage(jsonLd?.image);
    if (!urls.length && fallback) urls.push(fallback);
    return [...new Set(urls)].slice(0, 10);
}

function decodeTumblrText(value: string): string {
    return decodeHtmlEntities(value)
        .replace(/&nbsp;/gi, ' ')
        .replace(/&#x([0-9a-f]+);/gi, (_match, digits: string) => {
            const codePoint = Number.parseInt(digits, 16);
            return Number.isSafeInteger(codePoint) && codePoint <= 0x10FFFF
                ? String.fromCodePoint(codePoint)
                : '';
        })
        .replace(/&#(\d+);/g, (_match, digits: string) => {
            const codePoint = Number.parseInt(digits, 10);
            return Number.isSafeInteger(codePoint) && codePoint <= 0x10FFFF
                ? String.fromCodePoint(codePoint)
                : '';
        });
}

function safeMarkdownUrl(value: string): string | undefined {
    try {
        const parsed = new URL(decodeTumblrText(value));
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return undefined;
        return parsed.toString().replace(/\)/g, '%29');
    } catch {
        return undefined;
    }
}

function tumblrBlockMarkdown(value: string): string {
    const withLinks = value.replace(
        /<a\b([^>]*)>([\s\S]*?)<\/a>/gi,
        (_match, attributes: string, label: string) => {
            const href = attributes.match(/\bhref\s*=\s*(["'])(.*?)\1/i)?.[2];
            const safeUrl = href ? safeMarkdownUrl(href) : undefined;
            return safeUrl ? `[${label}](${safeUrl})` : label;
        },
    );
    return decodeTumblrText(
        withLinks
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, '**$1**')
            .replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, '*$1*')
            .replace(/<[^>]+>/g, ''),
    )
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n[ \t]+/g, '\n')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
}

function tumblrPostBody(post: string): string {
    const blocks = [...post.matchAll(
        /<(p|h[1-6]|blockquote|li)\b[^>]*>([\s\S]*?)<\/\1>/gi,
    )]
        .map((match) => tumblrBlockMarkdown(match[2]))
        .filter(Boolean);
    return blocks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
}

type TimelinePost = {
    id?: unknown;
    idString?: unknown;
    blogName?: unknown;
    blog?: { name?: unknown; avatar?: { url?: unknown }[] };
    content?: { type?: unknown; text?: unknown }[];
    timestamp?: unknown;
    replyCount?: unknown;
    reblogCount?: unknown;
    likeCount?: unknown;
    noteCount?: unknown;
};

function timelinePost(html: string, requested: TumblrPostUrl): TimelinePost | undefined {
    const json = html.match(/<script\b[^>]*\sid=["']___INITIAL_STATE___["'][^>]*>([\s\S]*?)<\/script>/i)?.[1];
    if (!json) return;
    try {
        const objects: TimelinePost[] = JSON.parse(json)?.PeeprRoute?.initialTimeline?.objects;
        if (!Array.isArray(objects)) return;
        const blog = requested.blog.toLowerCase();
        return objects.find((item) =>
            (item?.idString ?? item?.id) === requested.postId
            && (typeof item.id !== 'string' || item.id === requested.postId)
            && (item.blog?.name ?? item.blogName) === blog
            && (item.blogName === undefined || item.blogName === blog)
        );
    } catch {
        return;
    }
}

function timelineStats(post: TimelinePost): string | undefined {
    const count = (icon: string, value: unknown) =>
        typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
            ? `${icon} ${value.toLocaleString('en-US')}` : undefined;
    const stats = [
        count('💬', post.replyCount),
        count('🔁', post.reblogCount),
        count('❤️', post.likeCount),
    ].filter(Boolean).join('  ');
    const notes = count('📝', post.noteCount);
    return stats || (notes ? `${notes} notes` : undefined);
}

function normalizeTimestamp(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

function isSensitiveTumblrPost(html: string): boolean {
    return (
        /<meta\b(?=[^>]*name=["']rating["'])(?=[^>]*content=["']adult["'])/i.test(html)
        || /["'](?:isAdult|is_adult|isNsfw|is_nsfw|shouldBlur)["']\s*:\s*true/i.test(html)
        || /["']content_rating["']\s*:\s*["']adult["']/i.test(html)
    );
}

function tumblrTagContext(value: unknown): string | undefined {
    const candidates = Array.isArray(value)
        ? value
        : typeof value === 'string'
            ? value.split(',')
            : [];
    const tags = candidates
        .filter((tag): tag is string => typeof tag === 'string')
        .map((tag) => tag.trim().replace(/^#/, '').replace(/\s+/g, '-'))
        .filter((tag) => /^[\p{L}\p{N}_-]{1,50}$/u.test(tag))
        .slice(0, 10);
    return tags.length ? tags.map((tag) => `#${tag}`).join(' ') : undefined;
}

export const tumblrHandler: PlatformHandler = {
    name: 'tumblr',
    patterns: [
        /^https:\/\/[\w-]+\.tumblr\.com\/post\/\d+/i,
        /^https:\/\/www\.tumblr\.com\/[\w-]+\/\d+/i,
    ],

    async handle(url: string, _env: Env): Promise<HandlerResponse> {
        const parsed = parseTumblrPostUrl(url);
        if (!parsed) return { success: false, error: 'Invalid Tumblr URL' };
        try {
            const result = await fetchTumblrHtml(parsed.canonical);
            const entry = timelinePost(result.html, parsed);
            const avatar = entry?.blog?.avatar;
            const authorAvatar = Array.isArray(avatar)
                ? avatar.map((image) => trustedTumblrMedia(image?.url)).find(Boolean)
                : undefined;
            const caption = Array.isArray(entry?.content) ? entry.content
                .map((block) => block?.type === 'text' && typeof block.text === 'string' ? block.text.trim() : '')
                .filter(Boolean).join('\n\n') : '';
            const seconds = entry?.timestamp;
            const published = typeof seconds === 'number' && Number.isSafeInteger(seconds) && seconds > 0
                ? new Date(seconds * 1000).toJSON() ?? undefined : undefined;
            const jsonLd = tumblrJsonLd(result.html);
            const post = tumblrPostFragment(result.html);
            const pageTitle = metaContent(result.html, 'og:title').trim();
            const title = truncateText(pageTitle || 'Tumblr post', 300);
            const description = truncateText(
                caption || tumblrPostBody(post)
                || (typeof jsonLd?.articleBody === 'string' ? jsonLd.articleBody : '')
                || metaContent(result.html, 'og:description').replace(
                    /^💬\s*[\d,]+\s+🔁\s*[\d,]+\s+❤️?\s*[\d,]+\s*·\s*/u, '',
                ),
                2_800,
            );
            const authorName = pageTitle || (typeof jsonLd?.author?.name === 'string'
                ? jsonLd.author.name.trim()
                : parsed.blog);
            const authorUrl = typeof jsonLd?.author?.url === 'string' && isTrustedTumblrUrl(jsonLd.author.url)
                ? jsonLd.author.url
                : `https://${parsed.blog}.tumblr.com/`;
            const sensitive = isSensitiveTumblrPost(result.html);
            const video = sensitive ? undefined : tumblrVideo(result.html, result.canonical, parsed);
            const images = video ? [] : tumblrImages(post, jsonLd);
            const noteMatch = result.html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
                .match(/\b([\d,]+)\s+notes?\b/i);
            const notes = noteMatch ? Number(noteMatch[1].replace(/,/g, '')) : 0;
            const tagContext = tumblrTagContext(jsonLd?.keywords)
                || tumblrTagContext(metaContent(result.html, 'keywords'))
                || tumblrTagContext(metaContent(result.html, 'parsely-tags'));
            return {
                success: true,
                source: 'first-party',
                data: {
                    title,
                    description,
                    url: parsed.canonical,
                    siteName: getBrandedSiteName('tumblr'),
                    authorName: authorName || parsed.blog,
                    authorHandle: `@${parsed.blog}`,
                    authorUrl,
                    authorAvatar: entry ? authorAvatar : jsonLdImage(jsonLd?.author),
                    video,
                    image: video?.thumbnail ?? (images.length === 1 ? images[0] : undefined),
                    images: images.length > 1 ? images : undefined,
                    timestamp: entry ? published : normalizeTimestamp(jsonLd?.datePublished),
                    stats: entry ? timelineStats(entry) : notes > 0 ? `📝 ${notes.toLocaleString('en-US')} notes` : undefined,
                    context: tagContext,
                    sensitive,
                    color: platformColors.tumblr,
                    platform: 'tumblr',
                },
            };
        } catch (error) {
            return {
                success: false,
                error: error instanceof Error ? error.message : 'Tumblr metadata unavailable',
                redirect: parsed.canonical,
            };
        }
    },
};
