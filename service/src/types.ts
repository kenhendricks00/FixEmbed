/**
 * FixEmbed Service - Type Definitions
 */

// Environment bindings for Cloudflare Workers
export interface Env {
    SITE_NAME: string;
    BRANDING_NAME: string;
    EMBED_DOMAIN: string;
    ENABLE_CACHE: string;
    CACHE_TTL: string;
    EMBED_CACHE?: KVNamespace;
    TOPGG_WEBHOOK_SECRET?: string;
    DISCORD_BOT_TOKEN?: string;
    FIXEMBED_GUILD_ID?: string;
    FIXEMBED_VOTER_ROLE_ID?: string;
    TOPGG_BOT_ID?: string;
    PIXIV_RELAY_URL?: string;
    PIXIV_RELAY_SECRET?: string;
    AI?: Ai;
}

// Supported platforms
export type Platform =
    | 'twitter'
    | 'instagram'
    | 'reddit'
    | 'threads'
    | 'pixiv'
    | 'bluesky'
    | 'youtube'
    | 'bilibili'
    | 'pinterest'
    | 'tiktok'
    | 'tumblr'
    | 'twitch'
    | 'deviantart';

export type XVerificationBadge = 'premium' | 'organization' | 'government';
export type SensitivityType = 'nsfw' | 'spoiler';

// Embed data returned by handlers
export interface EmbedData {
    // Basic info
    title: string;
    description: string;
    /** Complete creator-authored text when title is intentionally shortened. */
    caption?: string;
    url: string;
    siteName: string;

    // Author info
    authorName?: string;
    authorHandle?: string;
    authorUrl?: string;
    authorAvatar?: string;
    authorVerification?: XVerificationBadge;

    // Media
    image?: string;
    images?: string[];  // For carousel/multiple images
    video?: VideoEmbed;
    /** Source-authored alt text aligned with rendered video/image order. */
    mediaDescriptions?: string[];

    // Metadata
    color?: string;
    timestamp?: string;
    platform: Platform;
    stats?: string;
    /** Compact platform-specific context rendered below post media. */
    context?: string;
    sections?: EmbedSection[];
    mode?: 'gallery' | 'mosaic';
    mediaOrigin?: 'post' | 'quote';
    /** True when source-platform metadata says media should be hidden until revealed. */
    sensitive?: boolean;
    /** Independent reasons that determine which visibility control applies. */
    sensitivityTypes?: SensitivityType[];
    /** Source language supplied by a platform when available. */
    sourceLanguage?: string;
    /** Present when FixEmbed replaced primary or quoted-post text with a requested translation. */
    translation?: TranslationMetadata;
}

export interface TranslationMetadata {
    sourceLanguage: string;
    sourceLanguageName: string;
    targetLanguage: string;
    originalUrl: string;
}

export interface EmbedSection {
    kind: 'poll' | 'quote' | 'community-note' | 'article' | 'link-card' | 'tombstone';
    title: string;
    body: string;
    url?: string;
    authorName?: string;
    authorHandle?: string;
    authorUrl?: string;
    authorAvatar?: string;
    authorVerification?: XVerificationBadge;
    images?: string[];
    video?: VideoEmbed;
    mediaDescriptions?: string[];
}

export interface VideoEmbed {
    url: string;
    width: number;
    height: number;
    thumbnail?: string;
    mediaType?: 'video' | 'gif';
}

// Handler response
export interface HandlerResponse {
    success: boolean;
    data?: EmbedData;
    error?: string;
    redirect?: string;
    source?: 'first-party' | 'fallback';
    /**
     * A translation was requested and expected, but no provider returned one.
     * The original card is still served, but it is not cached.
     */
    translationUnavailable?: boolean;
    /**
     * The card is usable but lacks media Discord needs to render it (for
     * example a video without a poster). It is served but never cached, so a
     * later request can replace it with a complete card.
     */
    incomplete?: boolean;
    /**
     * The URL looked like a supported link but failed verification (an
     * unverified AT Protocol app host). Routes treat it like an unknown link.
     */
    unsupported?: boolean;
    /**
     * Upper bound, in seconds, on how long this card may be cached. Used for
     * cards that go stale quickly, such as a live X broadcast. The configured
     * CACHE_TTL still applies when it is shorter.
     */
    cacheTtlSeconds?: number;
}

export interface HandlerOptions {
    language?: string;
    mode?: 'gallery' | 'mosaic';
}

// Platform handler interface
export interface PlatformHandler {
    name: Platform;
    patterns: RegExp[];
    handle: (url: string, env: Env, options?: HandlerOptions) => Promise<HandlerResponse>;
}

// API response from external services
export interface TwitterAPIResponse {
    data?: {
        text: string;
        author_id: string;
        attachments?: {
            media_keys?: string[];
        };
        created_at: string;
    };
    includes?: {
        users?: Array<{
            id: string;
            name: string;
            username: string;
            profile_image_url?: string;
        }>;
        media?: Array<{
            media_key: string;
            type: string;
            url?: string;
            preview_image_url?: string;
            variants?: Array<{
                bit_rate?: number;
                content_type: string;
                url: string;
            }>;
        }>;
    };
}

export interface RedditAPIResponse {
    data: {
        children: Array<{
            data: {
                title: string;
                selftext: string;
                author: string;
                subreddit: string;
                url: string;
                thumbnail?: string;
                preview?: {
                    images?: Array<{
                        source: { url: string; width: number; height: number };
                    }>;
                };
                is_video?: boolean;
                media?: {
                    reddit_video?: {
                        fallback_url: string;
                        width: number;
                        height: number;
                    };
                };
                created_utc: number;
            };
        }>;
    };
}
