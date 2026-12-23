## Unreleased

#### **Tumblr post details**
- The Tumblr heading shows the author's @handle once and links directly to the post. Posts without a caption no longer show an automatic title.
- Tumblr cards now show the blog avatar and how long ago the post was published. Hover over the timestamp in Discord to see the original date and time. Replies, reblogs, and likes appear below the media when stats are on and stay out of the caption.

#### **Tumblr videos**
- Fixed Tumblr links showing only the caption and counts when the post has a playable video. Both www and blog links now show the inline video with its poster when Tumblr provides one.

#### **Twitch live channel cards**
- Fixed live Twitch channel cards in the FixEmbed bot showing raw Markdown and the channel link, for example `(https://www.twitch.tv/xqc)`, next to the stream title. The bot turned the whole stream title into a link, and titles with brackets, asterisks, and similar characters, which are common in emoji-heavy titles like xQc's, broke that link. Only the streamer's name is a link now. The stream title appears on its own line as plain text, with its wording, emoji, punctuation, and brackets exactly as on Twitch.
- Live cards now show LIVE and the category on the compact line with the viewer count (for example, "52.3K watching · LIVE · Just Chatting") and no longer show the channel's bio. The thumbnail, avatar, viewer count, and footer are unchanged. Offline channel cards, VODs, and clips look the same as before.

#### **X live broadcasts**
- Added support for X live broadcast links (`x.com/i/broadcasts/<id>`, also on twitter.com, mobile.twitter.com, mobile.x.com, fxtwitter.com, vxtwitter.com, and fixupx.com). Before, FixEmbed only recognized `/status/` links, so the bot ignored broadcasts and the hosted service sent them straight back to X with no card.
- A broadcast now gets an X card with the host's name, @handle, and avatar; the broadcast title; whether it is live now or has ended (with its length); the view count; the start time; and the current thumbnail as the large image. The card links to the original broadcast. The video itself is not embedded, because X streams broadcasts in a format Discord can't play.
- Live broadcast cards are cached for at most one minute, so the thumbnail, view count, and live status stay current. Ended broadcasts use the normal five-minute cache.
- Broadcast links always use FixEmbed's own card, even when the X provider is switched to FxTwitter or FixupX, because those services only redirect broadcasts back to X.

#### **X videos**
- Fixed videos missing from X posts that show the video in a website card, such as promoted posts with a "From google.com" card (for example, a GeminiApp post). X sends these videos only inside the card, not with the post's other media, so FixEmbed showed the text and stats with no video. The video now appears on the card, on the embed page, and in Discord's video player.
- Fixed X videos showing "Image failed to load" in Discord when the post offers a 4K version. FixEmbed always sent the highest-quality file, which can be close to 100 MB, and Discord can't load files that large. FixEmbed now sends the best version up to 1080p, and a lower one when a long video at 1080p would still be very large.
- X video cards now report the real width and height of the video file that is sent, instead of a fixed 1280-pixel width. For example, square videos are reported as 720×720 instead of 1280×1280.

#### **Bluesky quote posts with media**
- Fixed Bluesky quote posts that have their own video or images showing no media. Bluesky puts a quote post's own media in a different place than a plain post's, and FixEmbed only looked in the plain-post place, so these cards showed text only. A quote post now shows its own video, images, or link preview exactly like a plain post. This applies to bsky.app, bskyx.app, fxbsky.app, and other AT Protocol app links, and to the Discord video player.
- When a quote post has no media of its own, the card now shows the quoted post's video or images instead.

#### **Instagram links in Discord**
- Fixed Instagram links that sometimes unfurled in Discord with no preview at all. Discord reads a FixEmbed link in two steps: the page, then the post it points to. The hosted service fetched Instagram again for each step, and Instagram's answers differ from one request to the next, so the second step could get a different card than the first, or fail. Both steps now share the same card for five minutes, and the second step no longer contacts Instagram.
- Fixed Instagram reels whose card had a video but no poster image. Discord shows nothing for those. When Instagram refuses its own pages, the backup source has the video but never the poster. FixEmbed now gets the poster from Instagram's image link, retries once when a card still has no poster or no media, and never caches a card like that.
- Fixed reel captions from the backup source showing HTML codes such as `&#x2019;` instead of punctuation.
- Fixed Instagram posts and reels showing a title or a bare link with no media in Discord. KKInstagram, now the main working media source, was checked last and got only about a tenth of a second, so it timed out on every request. It now runs alongside the other sources with its own time limit, and FixEmbed only reads its redirect to Instagram's image and video servers instead of downloading from them, since those servers often refuse FixEmbed.
- Fixed Instagram reels in the FixEmbed bot's card showing a "Download" link instead of a video player. When Instagram's video servers refused FixEmbed, the video link sent Discord back to KKInstagram, which answers anything that isn't a bot with a web page instead of the video. The video link now sends Discord straight to the reel's video file on Instagram's servers.
- Link previews now use a single-line title. Instagram captions often contain line breaks and invisible separator characters.
- Fixed Instagram carousels with more than ten images falling back to a plain link. The bot now uploads the first ten images, Discord's per-message limit, and adds a "+N more on Instagram" link for the rest. Before, it asked Discord to fetch every image itself, which could miss the delivery deadline. If the images cannot be uploaded, the card is still sent, with Discord loading the images instead.

#### **X translation for Japanese and Chinese**
- Fixed `/zh` translation of X posts silently returning the original card. FxTwitter answers a `zh` request with a `zh-cn` translation, which FixEmbed rejected as the wrong language. Chinese regional codes are now matched to the requested language.
- Added `/zh-cn`, `/zh-tw`, `/zh-hant`, and other Chinese region and script suffixes on X links. `zh-cn` and `zh-hans` translate to Simplified Chinese; `zh-tw`, `zh-hant`, and `zh-hk` translate to Traditional Chinese. These suffixes were previously ignored by both the bot and the hosted service.
- Fixed X translations, most noticeably `/ja`, intermittently returning the original card. FxTwitter leaves out the translation on about one in five requests for every language, and the hosted service cached the untranslated card for five minutes, so retrying the same link kept failing. FixEmbed now retries FxTwitter up to three more times when a translation is expected but missing, and no longer caches a card whose requested translation is missing.
- Other platforms translated with Workers AI now accept `zh-cn` as Simplified Chinese. Traditional Chinese is not available there yet, so those cards keep the original text.

#### **Bluesky-compatible (AT Protocol) app links**
- Added support for Bluesky-compatible (AT Protocol) app links, such as those from W Social (`wsocial.eu`) and mu (`mu.social`). Any HTTPS site whose post link has the form `/profile/<handle-or-DID>/post/<id>`, or `/public/profile/...`, is recognized. No app is listed by name.
- Before converting a link from a site other than bsky.app, FixEmbed checks the handle, DID, and post ID syntax, then confirms the account and the post through the public AT Protocol API. Links that fail are ignored silently, as are a list of large sites that are not AT Protocol apps. bsky.app links work as before.
- Lookups are cached: found accounts and posts for an hour in the bot (posts for five minutes in the hosted service), missing ones for ten minutes, and API outages for one minute. Each request times out after 2 seconds in the bot and 4 seconds in the hosted service. Verification for a message finishes within 2.5 seconds, and at most three uncached links are checked per message.
- These cards are labelled AT Protocol, link back to the app the post was shared from, and follow the server's Bluesky setting.

#### **Reddit video audio**
- Restored audio on Reddit videos. Reddit changed the key order of its embed media sources, so FixEmbed stopped finding the muxed audio-and-video file and sent the silent DASH video track instead. Sources are now read as JSON regardless of key order.
- Fixed silent Reddit videos from the hosted service. Reddit blocks Cloudflare from the embed page that lists muxed files, so the Worker only saw the video-only DASH track. When Reddit's DASH manifest has an audio track, FixEmbed now serves `/video/reddit`, which combines the video and audio fragments into one MP4 without re-encoding. If the files can't be combined, it falls back to the silent video track.
- Fixed Reddit videos on popular posts showing only text. When a post's old.reddit page was larger than 512 KB because of its comments, FixEmbed discarded the whole page and fell back to a title-only card. It now reads the first 512 KB, which contains the post and its video player.
- Fixed playback for Reddit videos uploaded before 2020. Their DASH files are named without an `.mp4` extension, such as `DASH_360` and `audio`, so FixEmbed skipped them. `/video/reddit` now accepts these names and combines them with audio the same way as current videos.
- Fixed combined Reddit videos showing a 4–5 second duration and refusing to seek when played in a browser. The combined file dropped Reddit's `sidx` index and ignored byte-range requests, so players only knew the part they had downloaded. FixEmbed now plans the combined file from both files' indexes, writes a single `sidx` covering the full length, and answers range requests by fetching only the matching parts from Reddit. Files without a complete index keep the previous behavior.

#### **Isolated test instances**
- Added optional `FIXEMBED_API_BASE` and `FIXEMBED_TEST_GUILD_ID` settings so a separate test bot can read card metadata from a staging Worker and act in one test server only. A test instance skips onboarding DMs and support-server role changes. With both unset, the bot behaves as before.

#### **Premium purchase button**
- Fixed `/premium` and Premium settings showing Discord's "Product Unavailable" button when `PREMIUM_SKU_ID` names a SKU that cannot be bought, such as the subscription group. At startup the bot now checks the ID against the application's SKUs, uses the only purchasable subscription when the ID is wrong, and logs the correct value to set.
- Blank or non-numeric `PREMIUM_SKU_ID` values now disable Premium with a clear log line instead of failing when a Premium button is built.

#### **Bot and Worker refactor**
- Grouped the Discord bot implementation under `fixembed/`, reducing root Python files from 37 to one and turning the 2,876-line `main.py` into a seven-line launcher.
- Split commands, events, storage, delivery, card rendering, and settings into dedicated modules while preserving `python main.py`, existing database formats, and all 13 Discord commands.
- Consolidated automatic delivery modes, platform card dispatch, and standard Worker metadata requests to reduce repeated logic.
- Serialized startup initialization, added shutdown cleanup for background sends and open resources, and made exhausted SQLite lock retries report failures.
- Split the 1,660-line Worker entry point into six route modules and a 38-line entry point with shared embed-request preparation.
- Removed unreachable debug implementations and the unused nested Worker source copy, reducing TypeScript under `service/src/` from 20,298 to 14,141 lines.
- Increased total bot Python from 10,689 to 11,143 lines across the launcher and package. Entry-point reductions primarily reflect moved code; source line counts include comments and blank lines and exclude tests and build scripts.
- Updated imports, CI, documentation, and deployment packaging for the new layout, with 65 runtime files in the verified SparkedHost bundle.
- Expanded passing Python tests from 274 to 286 and Worker tests from 167 to 171, including packaged-bot import and command-registration checks.
- Passed Worker type checking, Python import linting and compilation, release metadata checks, archive verification, and a Wrangler deployment dry run. Live Discord operation and a Docker image build remain unverified.

#### **Threads share links**
- Restored automatic conversion for current `threads.com/share/...` links by resolving them to canonical Threads posts before rendering.
- Preserved signed Threads profile-picture URLs so Discord can retrieve creator avatars reliably.
- Rejected malformed share URLs and redirects outside Threads before any post metadata is fetched.

#### **Content visibility controls**
- Added independent server-wide **Show NSFW** and **Show Spoilers** controls for rich cards.
- Added per-channel overrides that can inherit, show, or hide each content type independently.
- Made Discord NSFW channels show both content types by default while allowing explicit channel overrides to take precedence.
- Preserved separate NSFW and spoiler classifications from Reddit and TikTok source metadata.

#### **Reddit link cards**
- Expanded Reddit link posts with their linked article, preview image, subreddit identity, publication time, upvotes, and comments.
- Restored complete Reddit self-post bodies when the JSON API is blocked, including text after apostrophes and the source paragraph and heading structure.
- Stopped text-only Reddit posts from rendering Reddit's generic fallback logo as if it were attached post media.
- Corrected subreddit avatars to use Reddit's community icon instead of unrelated legacy header artwork.
- Restored image posts by preferring Reddit's direct media files over crawler thumbnails that Discord cannot load.
- Restored playable Reddit videos with audio when the JSON API is blocked by preferring Reddit's signed, muxed packaged media and falling back to bounded DASH recovery instead of rendering only the poster image.

#### **Free all-platform translation**
- Made the default translation setting free and applied it to every supported social platform.
- Matched Embedded-style cards by replacing primary and quoted-post text when translation succeeds and adding `Translated from [language]` to the footer.
- Preserved X translation fidelity by using the platform-provided Grok translation for primary and quoted posts, including emojis, links, line breaks, and surrounding context.
- Improved source-language detection for short Hindi captions mixed with Latin names and hashtags.
- Preserved emojis, creator names, hashtags, links, and spacing around translated Hindi prose.
- Kept emoji variation selectors out of Hindi translation jobs so valid translations are not discarded.
- Restored Instagram profile pictures from owner-bound reel metadata when the legacy avatar markup is absent.
- Preserved original-language cards whenever language detection or Workers AI translation is unavailable.
- Migrated existing default X translation preferences automatically.

#### **Instagram Reel diagnostics**
- Added correlated, privacy-safe relay telemetry for Instagram Reel streams, upstream response degradation, and fetch failures without recording source URLs or shortcodes.

#### **DeviantArt deviations**
- Added public DeviantArt deviation and Sta.sh cards across automatic conversion, `/fix`, settings, reliability status, and production conformance.
- Preserved artwork titles, artist attribution, signed full-size images, publication times, views, favorites, comments, downloads, copyright context, and the dedicated DeviantArt application emoji.
- Rendered mature artwork behind Discord spoilers and kept public video deviations on a safe official preview until a reliable direct playback source is proven.
- Moved official DeviantArt oEmbed retrieval into the bot runtime after DeviantArt blocked Cloudflare Worker requests, preventing public deviations from degrading to legacy link embeds.
- Used the uploaded download application emoji for DeviantArt download counts.
- Documented and ticketed Facebook support as a gated follow-up because current first-party parity requires Meta Page Public Content Access, App Review, and business verification.

#### **TikTok, Tumblr, Twitch, and safer media**
- Restored current `vt.tiktok.com` short links that redirect through TikTok's mobile video route and split paginated photo posts across multiple Discord galleries so every source image is included.
- Added first-party TikTok video, Tumblr post, and Twitch clip, VOD, and channel cards across automatic conversion, `/fix`, context commands, settings, status probes, and production conformance.
- Matched TikTok and Tumblr cards to the creator-first Embedded layout with right-side avatars, direct TikTok video or slideshow media, engagement details, and Tumblr tags below galleries.
- Restored complete Tumblr post bodies, inline links and emphasis, and high-resolution themed-blog media instead of shortened Open Graph summaries.
- Simplified Tumblr creator headers to one linked, correctly cased blog name instead of repeating the username as a separate handle.
- Restored Tumblr hashtags from themed-blog tag metadata so the tag row appears beneath post media.
- Replaced Tumblr's generic notes symbol with the dedicated application emoji.
- Added the dedicated TikTok share application emoji to the engagement row.
- Simplified Twitch creator headers to one linked profile name and replaced the generic footer dot with the Twitch application emoji.
- Moved Twitch clip game, clipper, and duration metadata beside the view count beneath the video.
- Added FxTikTok as a bounded emergency fallback when TikTok blocks both its public page data and official oEmbed response.
- Recovered missing TikTok avatars from the creator's public profile, used FxTikTok relay URLs for stable Discord-fetchable media, and signed Twitch clip media URLs with CloudFront-aware production probes.
- Added platform-aware creator, context, gallery, mixed-media, timestamp, and engagement fields when each source exposes them.
- Restored complete Instagram carousels by reading escaped first-party sidecar data, preserving every distinct source image, and splitting galleries at Discord's 10-item component limit.
- Restored Instagram like and comment counts from the current escaped first-party sidecar fields, with bounded public-page enrichment when anonymous embed data omits them.
- Routed Instagram carousel images through a restricted FixEmbed relay, downloaded them concurrently, and attached them to the Components V2 message so Discord receives all ten images in source order without remote-media stalls.
- Restored the 15-second rich-card delivery deadline now that large Instagram galleries no longer depend on Discord fetching ten remote image URLs.
- Source-marked sensitive media now renders behind Discord spoilers across all Components V2 cards.

## v1.5.0 (07/17/2026)

#### **Release highlights**
- Completed FixEmbed's modern Discord Components V2 overhaul across every supported social platform, settings, and informational commands.
- Brought first-party X cards to feature parity with rich quote posts, playable videos, looping GIFs, complete carousels, verification badges, translations, polls, articles, Community Notes, link cards, and original publication times.
- Added Pinterest support and expanded first-party recovery for Instagram, Reddit, Threads, Pixiv, Bluesky, Bilibili, and YouTube Community Posts.
- Introduced server-customizable Premium controls, private content-free analytics, server branding, automatic X translations, and bot/webhook conversion while keeping media quality and reliability improvements free.
- Added privacy-safe conversion and delivery diagnostics, live platform health, production conformance canaries, latency budgets, permission-aware delivery recovery, and complete SparkedHost deployment bundles.
- Added product-led personal/server installation surfaces, refreshed App Discovery marketing assets, and an onboarding DM for new server owners.
- Relicensed FixEmbed under AGPL-3.0-or-later with visible source and creator attribution across public surfaces.

#### **Server install repair**
- Fixed account/server install controls so server installation requests the required bot and application-command scopes instead of failing with "No scopes were provided."
- Requests the minimum channel, media, history, emoji, message-management, and thread permissions used by automatic Components V2 delivery.

#### **Product-led installation and discovery**
- Added distinct personal and server install paths across `/invite`, `/help`, `/about`, and the public website.
- Made personal installation the primary homepage action while preserving server installation for automatic conversion and settings.
- Added focused, indexable X/Twitter, Instagram, and Reddit landing pages plus a responsive product-proof section.
- Added allowlisted, privacy-safe install redirect attribution that records only the placement label and install context.
- Added launch copy, a demonstration storyboard, measurement guidance, and a consent-first testimonial process without adding promotional copy to social-card footers.

#### **Confirmed Discord delivery**
- Waits for queued Discord sends to finish before deleting or suppressing source messages, preserving the original whenever any replacement fails.
- Bounds every component and fallback send attempt to 15 seconds so a stalled Discord request cannot freeze the delivery queue.
- Uses a representative Instagram reel for public health checks so status reflects the format users actually depend on.

#### **Resilient live status refreshes**
- Bounded every public platform-health probe to seven seconds so one stalled upstream cannot hold the entire status report open.
- Coalesced concurrent status refreshes, reused verified reports for 60 seconds, and preserved a clearly marked recent report when an unexpected refresh fails.

#### **SparkedHost deployment integrity**
- Added a deterministic SparkedHost archive containing every root Python module and required runtime metadata, with per-file sizes and SHA-256 checksums in an embedded manifest.
- Made CI build, self-verify, and retain the complete deployment artifact so missing modules cannot hide behind partial manual uploads.

#### **Pixiv first-party reliability**
- Added a cached bot-local Pixiv metadata path so cards keep the real title, creator, profile link, high-resolution avatar, full gallery, publication time, and stats when Pixiv blocks Worker traffic.
- Added a restricted, signed FixEmbed relay contract for future Worker recovery without exposing a general-purpose URL proxy; relay startup remains explicitly opt-in until a reachable allocation is configured.
- Restored creator profile links and higher-resolution creator avatars in Phixiv recovery, validated fallback identity against the requested artwork, and restricted every media URL to trusted HTTPS proxy paths.

#### **Production latency budgets**
- Added reviewed per-card cold latency budgets to the production Components V2 canaries, with bounded over-budget degradation codes and the expected budget included in privacy-safe reports.
- Kept a single slow provider sample nonfatal so transient upstream variance stays visible without turning scheduled checks into alert noise.

#### **Bilibili cold-path latency**
- Overlapped official mobile-page recovery with the emergency BiliFix request after the direct Bilibili API is unavailable.
- Preserved first-party mobile metadata priority while allowing the fallback card to make progress during blocked official requests.

#### **Repeated-link edge caching**
- Added privacy-safe Cloudflare edge caching for successful public embed API responses, cutting repeated-link latency without caching failures.
- Isolated translations and gallery/mosaic layouts in separate hashed cache entries, kept source URLs out of cache keys, and limited freshness to five minutes.

#### **CI supply-chain hardening**
- Upgraded repository workflows to the official Node 24 action releases and pinned every third-party action to an immutable commit.
- Added a regression test that rejects floating action tags and deprecated release majors while keeping Dependabot responsible for reviewed updates.

#### **Provider recovery hardening**
- Added bounded official Pixiv oEmbed and Bilibili mobile-page recovery paths before external fallbacks when platform APIs reject Worker requests.
- Added privacy-safe first-party failure diagnostics without post identifiers or source URLs.
- Restricted the Pixiv media proxy to trusted HTTPS image hosts, validated every redirect, rejected non-image responses, and closed public access to internal diagnostic routes.

#### **Continuous embed conformance**
- Added an offline-tested semantic canary runner and reviewed production manifest covering all nine Worker platforms.
- Scheduled six-hour production checks for author, original timestamp, stats, media type, and structured-section contracts, with bounded privacy-safe reports retained for 14 days.
- Added first-party/fallback provenance to the public JSON embed API and corrected YouTube health checks to exercise community posts instead of ordinary videos.

#### **Permission-aware delivery recovery**
- Automatically falls back from delete/suppress to reply mode when Manage Messages is unavailable, preserving the fixed card instead of aborting conversion.
- Handles permission changes between preflight and Discord API calls without losing queued cards.
- Shows configured versus effective delivery behavior in Delivery settings and Debug, with privacy-safe aggregate recovery counts in Reliability.

#### **Discord delivery observability**
- Added bounded, process-local direct-delivery, link-rescue, complete-failure, pending-depth, and recent p95 delivery diagnostics.
- Replaced free-form queue exception logs with structured, privacy-safe events using fixed categories and random correlation IDs.
- Split Reliability into three explicit stages—live platform health, local card quality, and Discord delivery—and removed the ambiguous legacy process counter.

#### **Privacy-safe conversion observability**
- Added bounded, process-local rich-card quality telemetry with per-service success, link-fallback, recent p95 latency, and fixed failure categories.
- Replaced URL-bearing component-build warnings with structured fallback events containing only a random correlation ID, service, category, exception type, and duration.
- Added an actionable local card-quality section to Reliability while keeping live Worker provider health visually distinct.

#### **Live reliability diagnostics**
- Connected `/settings` Reliability and `/status` to the Worker's live per-platform first-party, fallback, outage, and latency probes.
- Added a refresh control, public dashboard shortcut, 30-second report cache, five-minute verified stale-data window, and retry cooldown after failed refreshes.
- Kept local bot delivery counters visible when live Worker health is temporarily unavailable without misreporting the platform as operational.
- Allowed up to 30 seconds for the Worker's multi-platform live probe and removed unused prefix-command parsing that logged `CommandNotFound` for manually typed slash text.

#### **Original post times**
- Standardized every social card footer to use the platform's original publication time instead of the time FixEmbed converted the link.
- Omit the time when upstream metadata does not provide a valid publication timestamp rather than displaying a misleading conversion time.

#### **Premium discovery**
- Added a restrained native Premium purchase button to `/settings` for non-subscribers while keeping social embed footers promotion-free.
- Added Premium custom footer branding with the server's live name and an optional server emoji across every Components V2 social card.
- Preserved a subtle `via FixEmbed` attribution and safely degraded to the standard footer when Premium is inactive.
- Added global social-card controls for custom accents, engagement stats, hashtags, and compact captions across every Components V2 renderer.
- Added a default X translation language with explicit per-link overrides taking priority.
- Added member and role exclusions for automatic processing, rechecking Premium entitlement on every settings mutation.
- Added private 30-day analytics backed by content-free daily aggregates with 90-day retention.

#### **Server onboarding**
- Added a one-time Components V2 welcome DM to the server owner when FixEmbed joins a guild.
- The private card confirms immediate readiness and points owners to `/settings`, `/help`, Debug, and the support server without a sales prompt.

#### **Pinterest and acknowledgements**
- Added first-party Pinterest Pin metadata, full-size image and playable video cards, and safe `pin.it` short-link resolution.
- Added Pinterest Components V2 rendering, settings migration, public docs, status checks, commands, and localized service lists.
- Documented every current emergency fallback in `/about` and the README with its purpose and non-affiliation disclaimer.

#### **Licensing**
- Relicensed FixEmbed from MIT to the GNU Affero General Public License v3.0 or later.
- Added visible author attribution and source links to the hosted service and Discord `/about` surface.

#### **🚀 New Features**
- **`Components V2 Command Cards`**
  - Migrate `/about` and `/help` to the same branded Components V2 system as `/settings` and the remaining configuration commands.
  - Keep every localized help surface aligned with the complete supported-service list, including YouTube community posts.
- **`Richer First-Party X Embeds`**
  - Preserve every photo in X/Twitter carousel posts.
  - Render quoted posts as distinct nested cards with their author, avatar, linked handle, text, and media.
  - Render animated GIF posts as real `image/gif` media in Components V2 so Discord autoplays and loops them when the viewer's client settings allow it.
  - Preserve mixed photo/video media in Components V2 cards while keeping ordinary videos under playback controls.
  - Keep polls, quotes, translations, GIFs, and external video metadata when the fxTwitter recovery path is used.
  - Support opt-in translated posts by appending a two-letter language code to the status URL.
  - Render polls, quotes, Community Notes, long-form notes, X Articles, and website cards inline.
  - Add gallery and native multi-image mosaic URL modifiers.

#### **🔧 Backend Changes**
- **`Consistent Branded Discord Cards`**
  - Render every supported platform with the same creator, engagement, content, media, and branded footer hierarchy used by FixEmbed's X cards.
  - Condense card footers into linked FixEmbed and platform labels followed by the post time.
  - Use creator avatars when available and route non-X embeds through Discord's Mastodon-compatible status discovery.
- **`Discord X Text Rendering`**
  - Preserve paragraphs and numbered lists in ActivityPub-backed X embeds.
  - Carry the complete Discord-sized post description instead of truncating it at 1,000 characters.
  - Use an author-first ActivityPub layout for X videos, with post text before engagement and the original post timestamp in the footer.
- **`Automatic X Provider Switch`**
  - Allow automatic server conversions to use FxTwitter temporarily while `/fix` and direct FixEmbed links continue exercising the first-party renderer.
- **`Workers AI Translation`**
  - Translate requested X posts with Cloudflare's M2M100 binding while retaining the original text.
  - Keep the original first-party embed when translation is unavailable instead of failing the post.
- **`Direct X GraphQL Enrichment`**
  - Use X's guest GraphQL response as the primary rich-data source, with public syndication and FxTwitter retained as successive fallbacks.
  - Advertise all media through the existing first-party ActivityPub route for Discord multi-image support.

#### **🧪 Testing**
- Added regression coverage for multi-photo carousels, translations, polls, quotes, notes/articles, Community Notes, link cards, gallery mode, and native multi-image metadata.

## v1.4.8 (07/11/2026)

#### **🔧 Enhancements**
- **`Application Emoji Integration`**
  - Added the new YouTube application emoji to service settings and status views.
  - YouTube embed branding now follows the same icon-first layout as other supported platforms.

#### **🔧 Backend Changes**
- **`Consistent Platform Branding`**
  - Routed every YouTube metadata path through the shared branded-name formatter so first-party and fallback cards stay consistent.

#### **🧪 Testing**
- Added regression coverage for the YouTube application emoji ID and branded embed header.

#### **📝 Documentation**
- Updated the website, website documentation, metadata, and README to advertise YouTube Community Post support consistently.

## v1.4.7 (07/11/2026)

#### **🚀 New Features**
- **`YouTube Community Posts`**
  - Added first-party embeds for YouTube community post links.
  - Community cards include the creator, post text, engagement stats, avatar, and the largest available image.

#### **🔧 Enhancements**
- **`Instagram Share Links`**
  - Added support for Instagram `/share/p/` and `/share/reel/` URLs.
  - Share links are resolved directly through Instagram before entering FixEmbed's existing post and reel pipeline.
- **`Tagged User Context`**
  - Messages replaced in delete mode now preserve the users tagged in the original message.
  - Preserved tags are displayed without sending duplicate mention notifications.

#### **🔧 Backend Changes**
- **`First-Party Community Post Parser`**
  - Added resilient parsing for YouTube post data and Open Graph metadata with native-link fallback behavior.
- **`Safe Mention Delivery`**
  - Extended the Discord send queue to carry explicit allowed-mention policies.
- **`Existing Server Migration`**
  - Added a one-time migration that enables YouTube community posts for existing guilds while preserving later administrator opt-outs.

#### **🧪 Testing**
- Added regression coverage for YouTube community layouts, Instagram share resolution, and tagged-user preservation.

## v1.4.6 (07/11/2026)

#### **🚀 New Features**
- **`Premium Supporters Role`**
  - Active Premium purchasers now automatically receive the `Supporters` role in the FixEmbed Support Server.
  - Subscribers who join the support server after purchasing Premium receive the role when they arrive.

#### **🔧 Enhancements**
- **`Subscription Lifecycle Sync`**
  - Existing entitlements are reconciled when the bot starts so current subscribers are recognized immediately.
  - Entitlement creation and renewal preserve the role, while expiration, deletion, and refunds remove it.

#### **🧪 Testing**
- Added regression coverage for role grants, expirations, unrelated SKUs, and subscribers outside the support server.

## v1.4.5 (07/11/2026)

#### **🚀 New Features**
- **`Top.gg Voter Role Rewards`**
  - Added a first-party Top.gg vote webhook that automatically grants the existing `Voter` role in the FixEmbed Support Server.
  - Real `vote.create` events grant the role idempotently; Top.gg test events validate the endpoint without granting rewards.

#### **🔧 Backend Changes**
- **`Secure Webhook Verification`**
  - Added raw-body HMAC SHA-256 signature verification, timestamp replay protection, payload limits, and strict FixEmbed project validation.
  - Added an authenticated Discord REST role assignment with safe handling for voters who have not joined the support server.

#### **🧪 Testing**
- Added regression coverage for rejected signatures, valid vote rewards, and non-rewarding test events.

## v1.4.4 (07/11/2026)

#### **🔧 Enhancements**
- **`Reliable Reddit Post Cards`**
  - Added a first-party recovery path through Reddit's official embed page when its legacy JSON endpoint denies access.
  - Reddit cards now preserve the actual post title, author, image, score, and comment count instead of falling back to Reddit's generic community embed.

#### **🧪 Testing**
- Added regression coverage for Reddit JSON `403` responses and official embed recovery.

## v1.4.3 (07/11/2026)

#### **🔧 Enhancements**
- **`Classic X Card Layout`**
  - Restored the familiar X presentation with engagement stats, the linked `@handle`, tweet text, and media in that order.
  - Kept the standardized duplicate-content cleanup for Instagram and other platforms while treating X as an intentional layout exception.

#### **🧪 Testing**
- Added regression coverage to preserve X handles as titles and tweet text as body copy.

## v1.4.2 (07/11/2026)

#### **🔧 Enhancements**
- **`Consistent Platform Card Layout`**
  - Standardized every platform on the same creator, content, optional description, engagement, and media hierarchy.
  - Removed creator names from the content-title position when the handle or person is already displayed above it.
  - Prevented identical titles and descriptions from rendering twice.
- **`Instagram Engagement Context`**
  - Added likes and comment counts when Instagram includes them in its first-party embed data.

#### **🔧 Backend Changes**
- **`Shared Layout Normalization`**
  - Added one renderer-level normalization policy so first-party and fallback handlers remain visually consistent.
  - Updated Instagram recovery paths to preserve creator attribution without replacing the post caption.

#### **🧪 Testing**
- Added regression coverage for duplicate creator titles, distinct descriptions, and Instagram engagement stats.

## v1.4.1 (07/11/2026)

#### **🔧 Fixes**
- **`Instagram Media Rendering`**
  - Restored media for Instagram image posts when Instagram's embed document contains captions but omits media URLs.
  - Restored playable reel video embeds through FixEmbed's media proxy when the direct Instagram response is incomplete.
  - Added separate media recovery paths for VxInstagram and KKInstagram before the existing Snapsave fallback.
  - Normalized Instagram's HTML-escaped CDN query strings so Discord receives valid media URLs instead of double-escaped links.
  - Added an embed revision parameter so Discord recrawls corrected media instead of retaining stale caption-only cards.
  - Simplified Instagram cards to show attribution and the caption once instead of repeating the same text in the title and body.

#### **🔧 Backend Changes**
- **`Instagram Regression Coverage`**
  - Added post and reel tests that prevent caption-only Instagram embeds from returning unnoticed.

## v1.4.0 (07/11/2026)

#### **🚀 New Features**
- **`Direct-First Embed Pipeline`**
  - Every supported platform now attempts an original-platform data source before any external embed service.
  - FixEmbed owns URL handling, metadata parsing, branded rendering, media proxying, error handling, and fallback selection on its Cloudflare Worker.

#### **🔧 Enhancements**
- **`Instagram and YouTube Ownership`**
  - Instagram now uses its native embed document before VxInstagram or Snapsave.
  - YouTube now uses its official oEmbed endpoint before Invidious.
- **`Pixiv and Bilibili Ownership`**
  - Pixiv and Bilibili now query their original-platform metadata endpoints before Phixiv or VxBilibili.
- **`Honest Source Reporting`**
  - Handler responses identify direct rendering as first-party and external recovery paths as fallbacks.

#### **🔧 Backend Changes**
- **`Emergency Fallback Policy`**
  - FxTwitter, VxInstagram, Snapsave, Phixiv, VxBilibili, and Invidious remain available only when their respective direct path fails.
- **`Direct-Path Regression Coverage`**
  - Added tests that verify Instagram, YouTube, Pixiv, and Bilibili contact their original platforms before external services.

## v1.3.1 (07/11/2026)

#### **🔧 Fixes**
- **`Multi-Link Automatic Conversion`**
  - Removed a deprecated `TextChannel.trigger_typing()` call that caused automatic conversion to fail when a message contained multiple supported links.
- **`Runtime Compatibility Check`**
  - Added a regression check so the unsupported discord.py API cannot return unnoticed.

## v1.3.0 (07/11/2026)

#### **🚀 New Features**
- **`First-Party X/Twitter Embeds`**
  - FixEmbed now fetches and renders X/Twitter post text, authors, media, and engagement data through its own Cloudflare Worker.
  - FxTwitter remains available only as an emergency fallback when first-party rendering cannot complete.
- **`Multi-Link /fix`**
  - `/fix` now converts every supported link in one invocation while preserving the original order.
  - Already-fixed FixEmbed, FxTwitter, and Bluesky proxy links normalize back to canonical source URLs.

#### **🔧 Enhancements**
- **`One Canonical Link Engine`**
  - Slash commands, the message context command, and automatic conversion now share the same host-safe parser, labels, suppression rules, and FixEmbed URL builder.
  - Multi-link automatic conversion sends and deletes or suppresses once per message instead of repeating those actions for each link.
- **`Honest Reliability Dashboard`**
  - Replaced synthetic uptime percentages with live first-party/fallback state, current latency, check time, and incident notices.
  - Escaped live status content before rendering it in the dashboard.
- **`Release Metadata Guard`**
  - Added an automated release check so the bot version, manifests, service package, and changelog cannot silently drift apart.

#### **🔧 Fixes**
- **`Instagram Reels`**
  - Fixed Instagram `/reels/` links across the bot and embed service.
- **`Bluesky Link Recognition`**
  - Fixed Bluesky handles ending in `x.com` being misclassified as Twitter.
  - Added support for already-fixed `bskyx.app` links.
- **`Bluesky Post Text`**
  - Preserved the full text of Bluesky posts in embeds.
- **`Discord Sharding`**
  - Enabled Discord automatic sharding so large-scale gateway startup succeeds reliably.

## v1.2.7 (03/28/2026)

#### **🚀 New Features**
- **`New Status Page`**
  - Added a public status dashboard for the embed service with per-platform uptime, latency, and incident notices.
- **`Power User Commands`**
  - Added `/delivery`, `/quality`, `/rule`, and `/status` commands for faster advanced configuration and diagnostics.

#### **🔧 Enhancements**
- **`Icons for All Services`**
  - Added or completed branded icons for every supported service.
- **`Default Conversion Behavior`**
  - Set the default delivery behavior to suppress the original embed instead of deleting the original message.
- **`Language Selection UX`**
  - Added country flags to the language selector to make multilingual settings easier to scan.
- **`Threads.com Support`**
  - Added support for `threads.com` links alongside the existing `threads.net` URLs.
- **`Opt-Out Link Handling`**
  - Respect links wrapped in angle brackets (`< >`) so users can intentionally prevent automatic conversion.
- **`Embed Service Test Coverage`**
  - Added a lightweight TypeScript test harness for service URL parsing and handler routing.
  - Added coverage for supported platform routing and Twitter redirect behavior.
- **`Node-Compatible Service Imports`**
  - Updated the Cloudflare Worker TypeScript imports to run cleanly under direct local Node-based test execution.

#### **📝 Documentation**
- **`README Updates`**
  - Updated user-facing supported service strings across all translations.

## v1.2.6 (03/15/2026)

#### **🚀 New Features**
- **`Server Subscriptions (Premium Tier)`**
  - Integrated Discord Server Subscriptions via Entitlements API.
  - New `/premium` command to view perks, status, and subscribe for $1.99/month.
  - **`Custom Embed Colors`**: Premium guilds can now set a custom branding color for bot responses via `/settings`.

#### **🔧 Enhancements**
- **`Premium Perk: Bot Compatibility`**
  - Premium servers now process and fix links sent by other bots.
- **`Premium Perk: Clean Embeds`**
  - Removed "Sent by @user" label for premium servers to provide a cleaner look.
- **`Link Suppression Logic`**
  - Improved link suppression handling—wrapping a single link in `< >` no longer suppresses other non-wrapped links in the same message.
- **`Discoverability`**
  - Added a "💎 Premium" section to the `/help` command to showcase benefits.
  - Custom branding colors now apply to all bot command embeds (`/help`, `/about`, `/settings`, debug info).

#### **🔧 Backend Changes**
- **`Database Schema Update`**
  - Added `embed_color` column to `guild_settings` to persist custom colors.
- **`Subscription Lifecycle Handling`**
  - Implemented event handlers for subscription creation, update, and expiration.
  - Added in-memory caching for guild premium status to minimize API calls.

#### **📝 Documentation**
- **`Updated translations.py`**
  - Added 24 new translation keys for premium features across all 8 supported languages.
- **`Updated README.md`**
  - Added comprehensive Premium section detailing perks and setup.
  - Documented new link suppression behavior.
