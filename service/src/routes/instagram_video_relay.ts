import type { Context } from 'hono';

import type { Env } from '../types.ts';

type FixEmbedContext = Context<{ Bindings: Env }>;
type InstagramVideoProvider =
    | 'instagram'
    | 'kkinstagram'
    | 'snapsave'
    | 'vxinstagram'
    | 'other';
type UpstreamMediaType = 'video/mp4' | 'video/other' | 'image' | 'other' | 'unknown';

export function redactInstagramVideoRelayRequestLog(message: string): string {
    return message.replace(
        /\/video\/instagram\?[^ ]*/g,
        '/video/instagram?url=%5BREDACTED%5D',
    );
}

function classifyInstagramVideoProvider(rawUrl: string): InstagramVideoProvider {
    try {
        const hostname = new URL(rawUrl).hostname.toLowerCase();
        if (hostname === 'kkinstagram.com' || hostname.endsWith('.kkinstagram.com')) {
            return 'kkinstagram';
        }
        if (hostname === 'vxinstagram.com' || hostname.endsWith('.vxinstagram.com')) {
            return 'vxinstagram';
        }
        if (
            hostname === 'snapsave.app'
            || hostname.endsWith('.snapsave.app')
            || hostname === 'rapidcdn.app'
            || hostname.endsWith('.rapidcdn.app')
        ) {
            return 'snapsave';
        }
        if (
            hostname === 'cdninstagram.com'
            || hostname.endsWith('.cdninstagram.com')
            || hostname === 'fbcdn.net'
            || hostname.endsWith('.fbcdn.net')
        ) {
            return 'instagram';
        }
    } catch {
        // The existing redirect fallback remains responsible for invalid URLs.
    }
    return 'other';
}

function classifyUpstreamMediaType(contentType: string | null): UpstreamMediaType {
    const normalized = (contentType || '').split(';', 1)[0].trim().toLowerCase();
    if (normalized === 'video/mp4') return 'video/mp4';
    if (normalized.startsWith('video/')) return 'video/other';
    if (normalized.startsWith('image/')) return 'image';
    return normalized ? 'other' : 'unknown';
}

function parseContentLength(value: string | null): number | null {
    if (!value) return null;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function isInstagramCdnHost(hostname: string): boolean {
    return hostname === 'cdninstagram.com'
        || hostname.endsWith('.cdninstagram.com')
        || hostname === 'fbcdn.net'
        || hostname.endsWith('.fbcdn.net');
}

/**
 * KKInstagram sends only bot user agents to the video file; browsers and
 * media proxies get a 301 to an HTML landing page. When the relay cannot stream
 * a KKInstagram reel itself, hand the client the Instagram CDN file instead.
 */
async function resolveKkInstagramCdnUrl(videoUrl: string): Promise<string | null> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2000);
    try {
        const response = await fetch(videoUrl, {
            redirect: 'manual',
            signal: controller.signal,
            headers: {
                'User-Agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
                'Accept': 'video/*,*/*',
            },
        });
        response.body?.cancel().catch(() => {});
        const location = response.headers.get('Location');
        if (response.status < 300 || response.status >= 400 || !location) return null;
        const target = new URL(location, videoUrl);
        return target.protocol === 'https:' && isInstagramCdnHost(target.hostname.toLowerCase())
            ? target.toString()
            : null;
    } catch {
        return null;
    } finally {
        clearTimeout(timeoutId);
    }
}

async function redirectToPlayableSource(
    videoUrl: string,
    provider: InstagramVideoProvider,
    requestId: string,
): Promise<Response> {
    const target = provider === 'kkinstagram'
        ? await resolveKkInstagramCdnUrl(videoUrl) || videoUrl
        : videoUrl;
    return redirectToSource(target, requestId);
}

function redirectToSource(videoUrl: string, requestId: string): Response {
    return new Response(null, {
        status: 302,
        headers: {
            'Location': videoUrl,
            'X-FixEmbed-Request-ID': requestId,
        },
    });
}

export async function relayInstagramVideo(c: FixEmbedContext): Promise<Response> {
    const videoUrl = c.req.query('url');
    if (!videoUrl) {
        return c.json({ error: 'Missing video URL' }, 400);
    }

    const requestId = crypto.randomUUID();
    const provider = classifyInstagramVideoProvider(videoUrl);
    if (provider === 'other') {
        return c.json({ error: 'Unsupported Instagram video provider' }, 400);
    }
    const requestedRange = Boolean(c.req.header('Range'));
    const startedAt = Date.now();

    try {
        const response = await fetch(videoUrl, {
            headers: {
                'User-Agent': 'TelegramBot (like TwitterBot)',
                'Accept': 'video/*,*/*',
                'Range': c.req.header('Range') || 'bytes=0-',
            },
        });
        const upstreamResponseMs = Math.max(0, Date.now() - startedAt);
        const upstreamMediaType = classifyUpstreamMediaType(
            response.headers.get('Content-Type'),
        );
        const normalizedContentType = (response.headers.get('Content-Type') || '')
            .split(';', 1)[0]
            .trim()
            .toLowerCase();
        const hasContentRange = response.headers.has('Content-Range');
        const contentLength = parseContentLength(
            response.headers.get('Content-Length'),
        );

        if (!response.ok && response.status !== 206) {
            console.warn('instagram_video_relay', {
                requestId,
                provider,
                outcome: 'redirected',
                requestedRange,
                upstreamStatus: response.status,
                upstreamMediaType,
                hasContentRange,
                contentLength,
                upstreamResponseMs,
                failureStage: 'upstream_response',
            });
            return redirectToPlayableSource(videoUrl, provider, requestId);
        }

        const supportedMediaType = upstreamMediaType === 'video/mp4'
            || upstreamMediaType === 'video/other'
            || normalizedContentType === 'application/octet-stream';
        if (!supportedMediaType) {
            console.warn('instagram_video_relay', {
                requestId,
                provider,
                outcome: 'redirected',
                requestedRange,
                upstreamStatus: response.status,
                upstreamMediaType,
                hasContentRange,
                contentLength,
                upstreamResponseMs,
                failureStage: 'upstream_media_type',
            });
            return redirectToPlayableSource(videoUrl, provider, requestId);
        }

        console.info('instagram_video_relay', {
            requestId,
            provider,
            outcome: 'stream_started',
            requestedRange,
            upstreamStatus: response.status,
            upstreamMediaType,
            hasContentRange,
            contentLength,
            upstreamResponseMs,
        });

        const headers = new Headers();
        headers.set('Content-Type', 'video/mp4');
        headers.set('Accept-Ranges', 'bytes');
        headers.set('Cache-Control', 'public, max-age=3600');
        headers.set('Content-Disposition', 'inline; filename="instagram-video.mp4"');
        headers.set('X-Content-Type-Options', 'nosniff');
        headers.set('X-FixEmbed-Request-ID', requestId);

        const contentRange = response.headers.get('Content-Range');
        if (contentLength !== null) {
            headers.set('Content-Length', String(contentLength));
        }
        if (contentRange) {
            headers.set('Content-Range', contentRange);
        }

        return new Response(response.body, {
            status: response.status,
            headers,
        });
    } catch (error) {
        console.warn('instagram_video_relay', {
            requestId,
            provider,
            outcome: 'redirected',
            requestedRange,
            upstreamStatus: null,
            upstreamMediaType: 'unknown',
            hasContentRange: false,
            contentLength: null,
            upstreamResponseMs: Math.max(0, Date.now() - startedAt),
            failureStage: 'upstream_fetch',
            errorType: error instanceof Error ? error.name : 'unknown',
        });
        return redirectToPlayableSource(videoUrl, provider, requestId);
    }
}
