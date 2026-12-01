/**
 * FixEmbed Service - Twitter/X Handler
 * Uses Twitter's public Syndication API, with FxTwitter as an emergency fallback.
 */

import type {
    EmbedSection,
    Env,
    HandlerOptions,
    HandlerResponse,
    PlatformHandler,
    VideoEmbed,
    XVerificationBadge,
} from '../types.ts';
import { fetchWithTimeout, parseTwitterUrl, truncateText } from '../utils/fetch.ts';
import { formatStats, getBrandedSiteName, platformColors } from '../utils/embed.ts';
import { languageName, normalizeLanguage } from '../utils/translation.ts';
import {
    fetchTwitterGraphQL,
    normalizeTwitterPoll,
    normalizeTwitterUnifiedCardMedia,
    type TwitterMedia as SyndicationMedia,
    type TwitterTweetData as SyndicationTweet,
    type TwitterUrlEntity,
} from './twitter_graphql.ts';

function fallbackResponse(username: string, tweetId: string, error: string): HandlerResponse {
    return {
        success: false,
        source: 'fallback',
        redirect: `https://fxtwitter.com/${username}/status/${tweetId}`,
        error,
    };
}

interface FxTwitterMedia {
    type?: string;
    url?: string;
    thumbnail_url?: string;
    width?: number;
    height?: number;
    altText?: string;
    alt_text?: string;
    /** Seconds. */
    duration?: number;
    variants?: Array<{ url?: string; bitrate?: number; content_type?: string }>;
}

interface FxTwitterPoll {
    choices?: Array<{ label?: string; count?: number; percentage?: number }>;
    total_votes?: number;
    ends_at?: string;
    time_left_en?: string;
}

interface FxTwitterTweet {
    id?: string;
    url?: string;
    text?: string;
    author?: {
        name?: string;
        screen_name?: string;
        avatar_url?: string;
        verification?: {
            verified?: boolean;
            type?: string;
        };
    };
    replies?: number;
    retweets?: number;
    likes?: number;
    views?: number;
    created_at?: string;
    lang?: string;
    translation?: {
        text?: string;
        source_lang?: string;
        target_lang?: string;
        provider?: string;
    };
    poll?: FxTwitterPoll;
    quote?: FxTwitterTweet;
    possibly_sensitive?: boolean;
    media?: {
        all?: FxTwitterMedia[];
        photos?: FxTwitterMedia[];
        videos?: FxTwitterMedia[];
        external?: FxTwitterMedia;
    };
}

function requestedTranslationLanguage(options: HandlerOptions): string | undefined {
    return normalizeLanguage(options.language);
}

/** FxTwitter answers a bare `zh` with `zh-cn`, so ask for the regional code directly. */
function fxTwitterLanguagePath(language: string): string {
    return language === 'zh' ? 'zh-cn' : language;
}

async function fetchFxTwitterTweet(
    username: string,
    tweetId: string,
    language?: string,
): Promise<FxTwitterTweet | undefined> {
    const translationPath = language ? `/${fxTwitterLanguagePath(language)}` : '';
    const url = `https://api.fxtwitter.com/${encodeURIComponent(username)}/status/${tweetId}${translationPath}`;
    try {
        const response = await fetchWithTimeout(
            url,
            {
                headers: {
                    'Accept': 'application/json',
                    'User-Agent': 'FixEmbed/1.4 (+https://fixembed.app)',
                },
            },
            5000,
        );
        if (!response.ok) return undefined;
        const body = await response.json() as { code?: number; tweet?: FxTwitterTweet | null };
        const tweet = body.code === 200 ? body.tweet : undefined;
        return tweet?.id === tweetId ? tweet : undefined;
    } catch {
        return undefined;
    }
}

function fxTranslation(
    tweet: FxTwitterTweet | undefined,
    requestedLanguage: string,
): { text: string; sourceLanguage: string; targetLanguage: string } | undefined {
    const text = tweet?.translation?.text?.trim();
    const rawSourceLanguage = tweet?.translation?.source_lang?.trim().toLowerCase();
    const sourceLanguage = normalizeLanguage(rawSourceLanguage) || rawSourceLanguage;
    // FxTwitter reports regional codes such as `zh-cn` and `zh-tw`.
    const targetLanguage = normalizeLanguage(tweet?.translation?.target_lang);
    if (
        !text
        || !sourceLanguage
        || targetLanguage !== requestedLanguage
        || sourceLanguage === targetLanguage
    ) {
        return undefined;
    }
    return { text, sourceLanguage, targetLanguage };
}

/** X language tags for posts with no translatable prose (media, hashtags, mentions, etc.). */
const UNTRANSLATABLE_TWEET_LANGUAGES = new Set(['und', 'zxx', 'art']);

/** Whether FxTwitter should return a translation of this post into the requested language. */
function expectsFxTranslation(
    tweet: FxTwitterTweet | undefined,
    requestedLanguage: string,
): boolean {
    const language = tweet?.lang?.trim().toLowerCase();
    if (!tweet?.text?.trim() || !language) return false;
    if (UNTRANSLATABLE_TWEET_LANGUAGES.has(language) || /^q[a-z]{2}$/.test(language)) {
        return false;
    }
    return normalizeLanguage(language) !== requestedLanguage;
}

function missingFxTranslation(
    tweet: FxTwitterTweet,
    requestedLanguage: string,
): boolean {
    return (
        (expectsFxTranslation(tweet, requestedLanguage) && !tweet.translation)
        || (expectsFxTranslation(tweet.quote, requestedLanguage) && !tweet.quote?.translation)
    );
}

const FX_TRANSLATION_ATTEMPTS = 4;

/**
 * Fetch a translated post from FxTwitter. FxTwitter intermittently answers
 * a translation request without the `translation` field (about one in five
 * requests in November 2026, for every target language), so retry a few
 * times before serving the original text.
 */
async function fetchFxTwitterTranslation(
    username: string,
    tweetId: string,
    language: string,
): Promise<{ tweet: FxTwitterTweet | undefined; missing: boolean }> {
    let tweet: FxTwitterTweet | undefined;
    for (let attempt = 0; attempt < FX_TRANSLATION_ATTEMPTS; attempt += 1) {
        tweet = await fetchFxTwitterTweet(username, tweetId, language);
        if (!tweet) return { tweet, missing: true };
        if (!missingFxTranslation(tweet, language)) return { tweet, missing: false };
    }
    return { tweet, missing: true };
}

type TwitterVerificationUser = {
    verified?: boolean;
    is_blue_verified?: boolean;
    verified_type?: string;
    verification?: {
        verified?: boolean;
        type?: string;
    };
};

export function twitterVerificationBadge(user?: TwitterVerificationUser): XVerificationBadge | undefined {
    const type = String(user?.verified_type ?? user?.verification?.type ?? '').toLowerCase();
    if (type === 'government') return 'government';
    if (type === 'business' || type === 'organization') return 'organization';
    if (
        type === 'individual'
        || type === 'blue'
        || type === 'premium'
        || user?.is_blue_verified === true
        || user?.verified === true
        || user?.verification?.verified === true
    ) {
        return 'premium';
    }
    return undefined;
}

export function highResolutionTwitterAvatar(avatarUrl: string): string {
    try {
        const url = new URL(avatarUrl);
        if (url.hostname.toLowerCase() !== 'pbs.twimg.com') return avatarUrl;
        url.pathname = url.pathname.replace(
            /_(?:normal|bigger|mini|200x200|400x400)(?=\.[^/.]+$)/i,
            '',
        );
        return url.toString();
    } catch {
        return avatarUrl;
    }
}

function animatedGifUrl(mediaUrl: string): string {
    try {
        const url = new URL(mediaUrl);
        if (
            url.protocol !== 'https:'
            || url.hostname.toLowerCase() !== 'video.twimg.com'
            || !/^\/tweet_video\/[^/]+\.mp4$/i.test(url.pathname)
        ) {
            return mediaUrl;
        }
        return `https://gif.fxtwitter.com${url.pathname.replace(/\.mp4$/i, '.gif')}`;
    } catch {
        return mediaUrl;
    }
}

function twitterTextWithExpandedLinks(
    text: string,
    entities?: { media?: SyndicationMedia[]; urls?: TwitterUrlEntity[] },
): string {
    let rendered = text;
    for (const entity of entities?.urls || []) {
        const shortUrl = entity.url.trim();
        const expandedUrl = entity.expanded_url?.trim();
        if (!shortUrl || !expandedUrl) continue;
        try {
            const destination = new URL(expandedUrl);
            if (!['http:', 'https:'].includes(destination.protocol)) continue;
            const label = (entity.display_url?.trim() || destination.hostname)
                .replace(/([\\[\]])/g, '\\$1');
            const safeDestination = destination.toString()
                .replace(/\(/g, '%28')
                .replace(/\)/g, '%29');
            rendered = rendered.replaceAll(shortUrl, `[${label}](${safeDestination})`);
        } catch {
            // Leave malformed URL entities for the final t.co cleanup below.
        }
    }
    for (const media of entities?.media || []) {
        if (media.url) rendered = rendered.replaceAll(media.url, '');
    }
    return rendered
        .replace(/https?:\/\/t\.co\/\w+/g, '')
        .replace(/[ \t]+\n/g, '\n')
        .trim();
}

function sourceMediaDescription(media?: {
    ext_alt_text?: string;
    altText?: string;
    alt_text?: string;
}): string {
    return truncateText(
        media?.ext_alt_text?.trim()
        || media?.altText?.trim()
        || media?.alt_text?.trim()
        || '',
        1024,
    );
}

function boundedMediaDescriptions(values: string[]): string[] | undefined {
    return values.some(Boolean) ? values : undefined;
}

function fxTwitterMedia(tweet: FxTwitterTweet): {
    image?: string;
    images?: string[];
    video?: VideoEmbed;
    mediaDescriptions?: string[];
} {
    const allMedia = tweet.media?.all || [];
    const photoMedia = (tweet.media?.photos || allMedia.filter((item) => item.type === 'photo'))
        .filter((item): item is FxTwitterMedia & { url: string } => (
            typeof item.url === 'string' && Boolean(item.url)
        ));
    const photos = photoMedia.map((item) => item.url);
    const firstVideo = (
        tweet.media?.videos
        || allMedia.filter((item) => ['video', 'gif', 'animated_gif'].includes(item.type || ''))
    )[0] || tweet.media?.external;
    const isGif = ['gif', 'animated_gif'].includes(firstVideo?.type || '');
    // FxTwitter's own `url` is the top-bitrate variant (4K on some posts), which Discord cannot proxy.
    const selected = !isGif && firstVideo
        ? selectTwitterVideoVariant(
            (firstVideo.variants || []).flatMap((variant) => (
                typeof variant.url === 'string'
                    ? [{ url: variant.url, bitrate: variant.bitrate, content_type: variant.content_type }]
                    : []
            )),
            Number(firstVideo.duration) > 0 ? Number(firstVideo.duration) * 1000 : undefined,
        )
        : undefined;
    const videoUrl = selected?.url || firstVideo?.url;
    const videoSize = selected?.width && selected.height
        ? { width: selected.width, height: selected.height }
        : { width: firstVideo?.width || 1280, height: firstVideo?.height || 720 };
    const video = firstVideo && videoUrl
        ? {
            url: isGif ? animatedGifUrl(videoUrl) : videoUrl,
            ...videoSize,
            thumbnail: firstVideo.thumbnail_url,
            mediaType: isGif ? 'gif' as const : 'video' as const,
        }
        : undefined;
    const mediaDescriptions = boundedMediaDescriptions([
        ...(video ? [sourceMediaDescription(firstVideo)] : []),
        ...photoMedia.slice(0, 4).map(sourceMediaDescription),
    ]);

    return {
        image: photos.length === 1 && !video ? photos[0] : undefined,
        images: photos.length > 1 || (photos.length === 1 && video) ? photos.slice(0, 4) : undefined,
        video,
        ...(mediaDescriptions ? { mediaDescriptions } : {}),
    };
}

function fxTwitterQuoteSection(
    tweet: FxTwitterTweet,
    translatedText?: string,
): EmbedSection | undefined {
    const quote = tweet.quote;
    const author = quote?.author;
    if (!quote || !author?.screen_name || !author.name) return undefined;
    const quoteMedia = fxTwitterMedia(quote);
    const quoteUrl = quote.url || (quote.id
        ? `https://x.com/${author.screen_name}/status/${quote.id}`
        : `https://x.com/${author.screen_name}`);
    return {
        kind: 'quote',
        title: 'Quoted post',
        body: truncateText(
            translatedText
            || quote.text?.replace(/https?:\/\/t\.co\/\w+/g, '').trim()
            || '',
            900,
        ),
        url: quoteUrl,
        authorName: author.name,
        authorHandle: `@${author.screen_name}`,
        authorUrl: `https://x.com/${author.screen_name}`,
        authorAvatar: author.avatar_url ? highResolutionTwitterAvatar(author.avatar_url) : undefined,
        authorVerification: twitterVerificationBadge(author),
        images: quoteMedia.images || (quoteMedia.image ? [quoteMedia.image] : undefined),
        video: quoteMedia.video,
        ...(quoteMedia.mediaDescriptions
            ? { mediaDescriptions: quoteMedia.mediaDescriptions }
            : {}),
    };
}

function fxTwitterPollSection(poll?: FxTwitterPoll): EmbedSection | undefined {
    const choices = (poll?.choices || []).filter((choice) => typeof choice.label === 'string');
    if (choices.length < 2) return undefined;
    const body = choices.map((choice) => {
        const percentage = Number(choice.percentage) || 0;
        const bar = '█'.repeat(Math.max(1, Math.round(percentage / 10)));
        return `${bar} ${choice.label} — ${percentage}% (${Number(choice.count) || 0})`;
    });
    const state = poll?.time_left_en || (poll?.ends_at ? `Ends ${poll.ends_at}` : 'Results');
    return {
        kind: 'poll',
        title: 'Poll',
        body: `${body.join('\n')}\n${Number(poll?.total_votes) || 0} votes · ${state}`,
    };
}

async function fetchFxTwitterFallback(
    username: string,
    tweetId: string,
    options: HandlerOptions,
    firstPartyError: string,
): Promise<HandlerResponse> {
    try {
        const language = requestedTranslationLanguage(options);
        const translated = language
            ? await fetchFxTwitterTranslation(username, tweetId, language)
            : undefined;
        const tweet = translated
            ? translated.tweet || await fetchFxTwitterTweet(username, tweetId)
            : await fetchFxTwitterTweet(username, tweetId);
        const author = tweet?.author;
        if (!tweet || !author?.screen_name || !author.name || !author.avatar_url) {
            return fallbackResponse(username, tweetId, firstPartyError);
        }

        const media = fxTwitterMedia(tweet);
        const canonicalUrl = `https://x.com/${author.screen_name}/status/${tweetId}`;
        const galleryMode = options.mode === 'gallery';
        const originalText = truncateText(tweet.text?.trim() || '', 3000);
        const platformTranslation = language ? fxTranslation(tweet, language) : undefined;
        const quoteTranslation = language ? fxTranslation(tweet.quote, language) : undefined;
        const translationSource = platformTranslation || quoteTranslation;
        const translation = translationSource
            ? {
                sourceLanguage: translationSource.sourceLanguage,
                sourceLanguageName: languageName(translationSource.sourceLanguage),
                targetLanguage: translationSource.targetLanguage,
                originalUrl: canonicalUrl,
            }
            : undefined;
        const description = platformTranslation
            ? truncateText(platformTranslation.text, 3000)
            : originalText;
        const sections = [
            fxTwitterPollSection(tweet.poll),
            fxTwitterQuoteSection(tweet, quoteTranslation?.text),
        ].filter((section): section is EmbedSection => Boolean(section));
        const quoteSection = sections.find((section) => section.kind === 'quote');
        let image = media.image;
        let images = media.images;
        let video = media.video;
        let mediaDescriptions = media.mediaDescriptions;
        let mediaOrigin: 'quote' | undefined;
        if (!image && !images && !video && quoteSection) {
            video = quoteSection.video;
            if (quoteSection.images?.length === 1 && !video) [image] = quoteSection.images;
            else if (quoteSection.images?.length) images = quoteSection.images;
            if (image || images || video) mediaOrigin = 'quote';
            if (mediaOrigin) mediaDescriptions = quoteSection.mediaDescriptions;
        }

        return {
            success: true,
            source: 'fallback',
            ...(translated?.missing ? { translationUnavailable: true } : {}),
            data: {
                title: `@${author.screen_name}`,
                description: galleryMode ? '' : description,
                url: canonicalUrl,
                siteName: getBrandedSiteName('twitter'),
                authorName: author.name,
                authorHandle: `@${author.screen_name}`,
                authorUrl: `https://x.com/${author.screen_name}`,
                authorAvatar: highResolutionTwitterAvatar(author.avatar_url),
                authorVerification: twitterVerificationBadge(author),
                image: image || video?.thumbnail,
                images,
                video,
                ...(mediaDescriptions ? { mediaDescriptions } : {}),
                color: platformColors.twitter,
                platform: 'twitter',
                sourceLanguage: translationSource?.sourceLanguage,
                translation,
                timestamp: tweet.created_at,
                stats: galleryMode ? undefined : formatStats({
                    comments: Number(tweet.replies) || undefined,
                    retweets: Number(tweet.retweets) || undefined,
                    likes: Number(tweet.likes) || undefined,
                    views: Number(tweet.views) || undefined,
                }),
                sections: galleryMode ? [] : sections,
                mode: options.mode,
                mediaOrigin,
                sensitive: tweet.possibly_sensitive === true,
            },
        };
    } catch {
        return fallbackResponse(username, tweetId, firstPartyError);
    }
}

/** Largest frame Discord is sent by default: 1080p, either orientation. */
const MAX_VIDEO_LONG_EDGE = 1920;
const MAX_VIDEO_SHORT_EDGE = 1080;
/**
 * Estimated-size budget (bitrate × duration). X's mp4 bitrates are nominal and overstate the
 * real file: Tesla's 46.5 s 1080p variant estimates at about 60 MB but is about 27 MB. Discord
 * fails to proxy files around 95 MB ("Image failed to load"), so longer 1080p clips drop to 720p.
 */
const MAX_ESTIMATED_VIDEO_BYTES = 80_000_000;

export interface TwitterVideoVariantInput {
    url: string;
    content_type?: string;
    bitrate?: number;
}

export interface SelectedTwitterVideoVariant {
    url: string;
    bitrate?: number;
    width?: number;
    height?: number;
}

/** X encodes variant frame sizes in the path, e.g. `/vid/avc1/1920x1080/<id>.mp4`. */
function variantDimensions(url: string): { width: number; height: number } | undefined {
    const match = url.match(/\/vid\/(?:[^/]+\/)?(\d{2,5})x(\d{2,5})\//);
    if (!match) return undefined;
    const width = Number(match[1]);
    const height = Number(match[2]);
    return width > 0 && height > 0 ? { width, height } : undefined;
}

/**
 * Pick the mp4 Discord can play: the highest-bitrate variant no larger than 1080p whose
 * estimated size fits the budget, else the smallest variant no larger than 1080p, else the
 * smallest variant overall. Variants without a size in the URL (GIF mp4s) count as within 1080p.
 */
export function selectTwitterVideoVariant(
    variants: TwitterVideoVariantInput[] | undefined,
    durationMs?: number,
): SelectedTwitterVideoVariant | undefined {
    const mp4s = (variants || [])
        .filter((variant) => (
            typeof variant.url === 'string'
            && Boolean(variant.url)
            && (variant.content_type === 'video/mp4' || variant.content_type === undefined)
            && !/\.m3u8(?:[?#]|$)/i.test(variant.url)
        ))
        .map((variant) => ({
            url: variant.url,
            bitrate: Number(variant.bitrate) > 0 ? Number(variant.bitrate) : undefined,
            ...variantDimensions(variant.url),
        }))
        .sort((left, right) => (right.bitrate || 0) - (left.bitrate || 0));
    if (!mp4s.length) return undefined;
    const withinFrameCap = mp4s.filter((variant) => (
        !variant.width
        || !variant.height
        || (
            Math.max(variant.width, variant.height) <= MAX_VIDEO_LONG_EDGE
            && Math.min(variant.width, variant.height) <= MAX_VIDEO_SHORT_EDGE
        )
    ));
    const durationSeconds = Number(durationMs) > 0 ? Number(durationMs) / 1000 : undefined;
    const fitsBudget = (variant: SelectedTwitterVideoVariant) => (
        !durationSeconds
        || !variant.bitrate
        || (variant.bitrate * durationSeconds) / 8 <= MAX_ESTIMATED_VIDEO_BYTES
    );
    return withinFrameCap.find(fitsBudget)
        || withinFrameCap[withinFrameCap.length - 1]
        || mp4s[mp4s.length - 1];
}

function twitterVideoEmbed(media?: SyndicationMedia): VideoEmbed | undefined {
    if (!media || media.type === 'photo') return undefined;
    const selected = selectTwitterVideoVariant(
        media.video_info?.variants,
        media.video_info?.duration_millis,
    );
    const isGif = media.type === 'animated_gif';
    const url = selected?.url && isGif ? animatedGifUrl(selected.url) : selected?.url;
    if (!url || !selected) return undefined;
    let width = selected.width;
    let height = selected.height;
    const original = media.original_info;
    if ((!width || !height) && Number(original?.width) > 0 && Number(original?.height) > 0) {
        width = Number(original?.width);
        height = Number(original?.height);
    }
    if (!width || !height) {
        // No real size anywhere: keep the historic 1280-wide frame at the post's aspect ratio.
        const [widthRatio, heightRatio] = media.video_info?.aspect_ratio || [16, 9];
        width = 1280;
        height = Math.round(width * (heightRatio / widthRatio));
    }
    return {
        url,
        width,
        height,
        thumbnail: media.media_url_https,
        mediaType: isGif ? 'gif' : 'video',
    };
}

export const twitterHandler: PlatformHandler = {
    name: 'twitter',
    patterns: [
        /(?:twitter\.com|x\.com)\/([^\/]+)\/status\/(\d+)/i,
    ],

    async handle(url: string, env: Env, options: HandlerOptions = {}): Promise<HandlerResponse> {
        const parsed = parseTwitterUrl(url);
        if (!parsed) {
            return { success: false, error: 'Invalid Twitter URL' };
        }

        try {
            let tweet = await fetchTwitterGraphQL(parsed.tweetId);
            if (!tweet) {
                const apiUrl = `https://cdn.syndication.twimg.com/tweet-result?id=${parsed.tweetId}&lang=en&token=0`;
                const response = await fetchWithTimeout(apiUrl, {
                    headers: {
                        'Accept': 'application/json',
                        'User-Agent': 'FixEmbed/1.4 (+https://fixembed.app)',
                    },
                }, 5000);
                if (!response.ok) {
                    return fetchFxTwitterFallback(
                        parsed.username,
                        parsed.tweetId,
                        options,
                        `Twitter API error: ${response.status}`,
                    );
                }
                tweet = await response.json() as SyndicationTweet;
                const card = (tweet as unknown as { card?: unknown }).card;
                tweet.poll ||= normalizeTwitterPoll(card);
                if (
                    !tweet.mediaDetails?.length
                    && !tweet.extended_entities?.media?.length
                    && !tweet.entities?.media?.length
                ) {
                    const cardMedia = normalizeTwitterUnifiedCardMedia(card);
                    if (cardMedia.length) tweet.mediaDetails = cardMedia;
                }
            }
            if (!tweet?.user || tweet.__typename === 'TweetTombstone') {
                return fetchFxTwitterFallback(
                    parsed.username,
                    parsed.tweetId,
                    options,
                    'Tweet not found, private, or deleted',
                );
            }

            const handle = tweet.user.screen_name;
            const description = truncateText(
                twitterTextWithExpandedLinks(tweet.text, tweet.entities),
                3000,
            );
            const media = tweet.mediaDetails || tweet.extended_entities?.media || tweet.entities?.media || [];
            const photoMedia = media.filter((item) => item.type === 'photo');
            const photos = photoMedia.map((item) => item.media_url_https);
            const firstVideo = media.find((item) => item.type !== 'photo');
            let image: string | undefined;
            let images: string[] | undefined;
            let video: VideoEmbed | undefined;
            let mediaDescriptions = boundedMediaDescriptions([
                ...(firstVideo ? [sourceMediaDescription(firstVideo)] : []),
                ...photoMedia.map(sourceMediaDescription),
            ]);
            let mediaOrigin: 'quote' | undefined;

            if (photos.length === 1 && !firstVideo) {
                [image] = photos;
            } else if (photos.length > 1 || (photos.length === 1 && firstVideo)) {
                images = photos;
            }

            if (firstVideo) {
                video = twitterVideoEmbed(firstVideo);
                if (video) {
                    image ||= firstVideo.media_url_https;
                }
            }

            const sections = [] as NonNullable<HandlerResponse['data']>['sections'];
            if (tweet.poll) {
                const choices = tweet.poll.choices.map((choice) => {
                    const bar = '█'.repeat(Math.max(1, Math.round(choice.percentage / 10)));
                    return `${bar} ${choice.label} — ${choice.percentage}% (${choice.count})`;
                });
                const state = tweet.poll.final ? 'Final results' : `Ends ${tweet.poll.endsAt || 'soon'}`;
                sections?.push({
                    kind: 'poll',
                    title: 'Poll',
                    body: `${choices.join('\n')}\n${tweet.poll.totalVotes} votes · ${state}`,
                });
            }
            if (tweet.quote) {
                if (tweet.quote.user && tweet.quote.text) {
                    const quoteHandle = tweet.quote.user.screen_name;
                    const quoteMedia = tweet.quote.mediaDetails || [];
                    const quotePhotos = quoteMedia
                        .filter((item) => item.type === 'photo')
                        .map((item) => item.media_url_https);
                    const quoteVideo = twitterVideoEmbed(
                        quoteMedia.find((item) => item.type !== 'photo'),
                    );
                    const quoteMediaDescriptions = boundedMediaDescriptions([
                        ...(quoteVideo
                            ? [sourceMediaDescription(
                                quoteMedia.find((item) => item.type !== 'photo'),
                            )]
                            : []),
                        ...quoteMedia
                            .filter((item) => item.type === 'photo')
                            .map(sourceMediaDescription),
                    ]);
                    sections?.push({
                        kind: 'quote',
                        title: 'Quoted post',
                        body: truncateText(
                            twitterTextWithExpandedLinks(
                                tweet.quote.text,
                                tweet.quote.entities,
                            ),
                            900,
                        ),
                        url: tweet.quote.id_str
                            ? `https://x.com/${quoteHandle}/status/${tweet.quote.id_str}`
                            : `https://x.com/${quoteHandle}`,
                        authorName: tweet.quote.user.name,
                        authorHandle: `@${quoteHandle}`,
                        authorUrl: `https://x.com/${quoteHandle}`,
                        authorAvatar: highResolutionTwitterAvatar(
                            tweet.quote.user.profile_image_url_https,
                        ),
                        authorVerification: twitterVerificationBadge(tweet.quote.user),
                        images: quotePhotos.length ? quotePhotos : undefined,
                        video: quoteVideo,
                        ...(quoteMediaDescriptions ? { mediaDescriptions: quoteMediaDescriptions } : {}),
                    });
                } else {
                    sections?.push({
                        kind: 'tombstone',
                        title: 'Quoted post unavailable',
                        body: tweet.quote.unavailableReason || 'This quoted post is unavailable.',
                    });
                }
            }
            if (tweet.communityNote) {
                sections?.push({
                    kind: 'community-note',
                    title: 'Community Note',
                    body: tweet.communityNote.text,
                    url: tweet.communityNote.url,
                });
            }
            if (tweet.article) {
                sections?.push({
                    kind: 'article',
                    title: tweet.article.title,
                    body: tweet.article.preview || 'Read the full article on X.',
                });
                if (!image && !images && !video && tweet.article.image) image = tweet.article.image;
            }
            if (tweet.linkCard) {
                sections?.push({
                    kind: 'link-card',
                    title: tweet.linkCard.title,
                    body: tweet.linkCard.description || tweet.linkCard.domain || 'Open link',
                    url: tweet.linkCard.url,
                });
                if (!image && !images && !video && tweet.linkCard.image) image = tweet.linkCard.image;
            }
            const canonicalUrl = `https://x.com/${handle}/status/${parsed.tweetId}`;
            const requestedLanguage = requestedTranslationLanguage(options);
            const translatedResult = requestedLanguage
                && (
                    requestedLanguage !== normalizeLanguage(tweet.lang)
                    || Boolean(tweet.quote)
                )
                && options.mode !== 'gallery'
                ? await fetchFxTwitterTranslation(parsed.username, parsed.tweetId, requestedLanguage)
                : undefined;
            const translatedTweet = translatedResult?.tweet;
            const primaryTranslation = requestedLanguage
                ? fxTranslation(translatedTweet, requestedLanguage)
                : undefined;
            const quoteIdsMatch = Boolean(
                translatedTweet?.quote?.id
                && tweet.quote?.id_str
                && translatedTweet.quote.id === tweet.quote.id_str,
            );
            const quoteTranslation = requestedLanguage && quoteIdsMatch
                ? fxTranslation(translatedTweet?.quote, requestedLanguage)
                : undefined;
            const quoteSection = sections?.find((section) => section.kind === 'quote');
            if (quoteSection && quoteTranslation) {
                quoteSection.body = truncateText(quoteTranslation.text, 900);
            }
            if (!image && !images && !video && quoteSection) {
                video = quoteSection.video;
                if (quoteSection.images?.length === 1 && !video) [image] = quoteSection.images;
                else if (quoteSection.images?.length) images = quoteSection.images;
                if (image || images || video) mediaOrigin = 'quote';
                if (mediaOrigin) mediaDescriptions = quoteSection.mediaDescriptions;
            }
            const translationSource = primaryTranslation || quoteTranslation;
            const translation = requestedLanguage && translationSource
                ? {
                    sourceLanguage: translationSource.sourceLanguage,
                    sourceLanguageName: languageName(translationSource.sourceLanguage),
                    targetLanguage: requestedLanguage,
                    originalUrl: canonicalUrl,
                }
                : undefined;

            return {
                success: true,
                source: 'first-party',
                ...(translatedResult?.missing ? { translationUnavailable: true } : {}),
                data: {
                    title: `@${handle}`,
                    description: options.mode === 'gallery'
                        ? ''
                        : truncateText(primaryTranslation?.text || description, 3000),
                    url: canonicalUrl,
                    siteName: getBrandedSiteName('twitter'),
                    authorName: tweet.user.name,
                    authorHandle: `@${handle}`,
                    authorUrl: `https://x.com/${handle}`,
                    authorAvatar: highResolutionTwitterAvatar(tweet.user.profile_image_url_https),
                    authorVerification: twitterVerificationBadge(tweet.user),
                    image,
                    images,
                    video,
                    ...(mediaDescriptions ? { mediaDescriptions } : {}),
                    color: platformColors.twitter,
                    platform: 'twitter',
                    sourceLanguage: translationSource?.sourceLanguage || tweet.lang?.toLowerCase(),
                    translation,
                    timestamp: tweet.created_at,
                    stats: options.mode === 'gallery' ? undefined : formatStats({
                        comments: tweet.conversation_count,
                        retweets: tweet.retweet_count,
                        likes: tweet.favorite_count,
                        views: Number(tweet.video?.viewCount || tweet.view_count_info?.count) || undefined,
                    }),
                    sections: options.mode === 'gallery' ? [] : sections,
                    mode: options.mode,
                    mediaOrigin,
                    sensitive: tweet.possibly_sensitive === true,
                },
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to fetch tweet';
            return fetchFxTwitterFallback(parsed.username, parsed.tweetId, options, message);
        }
    },
};
