import re
import unittest
from unittest.mock import AsyncMock, patch

from fixembed.platforms.deviantart import (
    build_deviantart_layout,
    fetch_deviantart_layout,
    normalize_deviantart_oembed_payload,
)
from fixembed.platforms.tiktok import build_tiktok_layout
from fixembed.platforms.tumblr import build_tumblr_layout
from fixembed.platforms.twitch import build_twitch_layout
from fixembed.presentation.preferences import CardPreferences


def serialized_container(layout):
    components = layout.to_components()
    if len(components) != 1:
        raise AssertionError("expected one Components V2 container")
    return components[0]


class NewPlatformEmbedTests(unittest.TestCase):
    def test_deviantart_card_keeps_artist_artwork_stats_time_and_spoiler(self):
        payload = {
            "title": "Fella Celebrates 100k",
            "description": "A milestone artwork.",
            "url": "https://www.deviantart.com/team/art/Fella-Celebrates-100k-971957229",
            "authorName": "DeviantArt Team",
            "authorHandle": "@team",
            "authorUrl": "https://www.deviantart.com/team",
            "image": "https://images-wixmp-ed30a86b8c4ca887773594c2.wixmp.com/fella.png?token=signed",
            "stats": "👁️ 1.2K views  ❤️ 56 favorites  💬 7 comments  ⬇️ 8 downloads",
            "context": "© 2023 team",
            "timestamp": "2023-08-08T12:34:56Z",
            "sensitive": True,
        }

        container = serialized_container(build_deviantart_layout(payload))
        rendered = str(container)
        header = str(container["components"][0])
        gallery = container["components"][1]

        self.assertIn("DeviantArt Team", header)
        self.assertIn("@team", header)
        self.assertIn("Fella Celebrates 100k", header)
        self.assertIn("A milestone artwork.", header)
        self.assertIn("<:views:1526255708683636896> 1.2K views", rendered)
        self.assertIn("<:like:1526255244483362866> 56 favorites", rendered)
        self.assertIn("<:comment:1526254715250282506> 7 comments", rendered)
        self.assertIn("© 2023 team", rendered)
        self.assertIn("<:deviantart:1528150711089500180>", rendered)
        self.assertIn("<t:", rendered)
        self.assertEqual(gallery["items"][0]["media"]["url"], payload["image"])
        self.assertTrue(gallery["items"][0]["spoiler"])

    def test_tiktok_card_keeps_creator_caption_thumbnail_and_spoiler(self):
        payload = {
            "title": "A TikTok caption",
            "description": "A TikTok caption",
            "url": "https://www.tiktok.com/@creator/video/7421234567890123456",
            "authorName": "Creator Name",
            "authorHandle": "@creator",
            "authorUrl": "https://www.tiktok.com/@creator",
            "authorAvatar": "https://p16-sign.tiktokcdn-us.com/avatar.jpeg",
            "image": "https://p16-sign.tiktokcdn-us.com/cover.jpeg",
            "video": {
                "url": "https://v16-webapp-prime.us.tiktok.com/video.mp4",
                "width": 576,
                "height": 1024,
            },
            "stats": "❤️ 25.5M 💬 251.4K 🔁 3.3M",
            "timestamp": "2024-07-16T12:30:00Z",
            "sensitive": True,
        }

        container = serialized_container(build_tiktok_layout(payload))
        rendered = str(container)
        header = str(container["components"][0])
        gallery = container["components"][1]

        self.assertIn("Creator Name", rendered)
        self.assertIn("@creator", rendered)
        self.assertIn("A TikTok caption", rendered)
        self.assertNotIn("###", header)
        self.assertIn("1527868616215629954", rendered)
        self.assertIn("<:share:1527880479305498744> 3.3M", rendered)
        self.assertIn("<t:", rendered)
        self.assertEqual(
            gallery["items"][0]["media"]["url"],
            "https://v16-webapp-prime.us.tiktok.com/video.mp4",
        )
        self.assertTrue(gallery["items"][0]["spoiler"])

    def test_tiktok_card_splits_all_images_across_multiple_galleries(self):
        images = [
            f"https://offload.tnktok.com/generate/image/7667963251073797398/{index}"
            for index in range(1, 26)
        ]
        payload = {
            "title": "A 25-image TikTok photo post",
            "description": "A 25-image TikTok photo post",
            "url": "https://www.tiktok.com/@creator/video/7667963251073797398",
            "authorName": "Creator Name",
            "authorHandle": "@creator",
            "authorUrl": "https://www.tiktok.com/@creator",
            "images": images,
        }

        container = serialized_container(build_tiktok_layout(payload))
        galleries = [
            component
            for component in container["components"]
            if "items" in component
        ]

        self.assertEqual([len(gallery["items"]) for gallery in galleries], [10, 10, 5])
        self.assertEqual(
            [
                item["media"]["url"]
                for gallery in galleries
                for item in gallery["items"]
            ],
            images,
        )

    def test_tumblr_heading_links_handle_to_post_even_without_caption(self):
        url = "https://www.tumblr.com/blue-moon/123/a-post"
        image = "https://64.media.tumblr.com/photo.jpg"
        for extra, caption in [
            ({"description": "Text only"}, "Text only"),
            ({"image": image, "description": ""}, ""),
            ({"image": image, "description": "#hidden"}, ""),
        ]:
            with self.subTest(extra=extra):
                payload = {
                    "url": url,
                    "authorHandle": "blue-moon",
                    "authorName": "Blue Moon",
                    "authorUrl": "https://blue-moon.tumblr.com/",
                    "title": "Post by @blue-moon · 1 photo",
                    **extra,
                }
                layout = build_tumblr_layout(payload, card_preferences=CardPreferences(show_hashtags=False))
                parts = serialized_container(layout)["components"]
                self.assertEqual(parts[0]["content"], f"**[@blue-moon]({url})**" + (f"\n{caption}" if caption else ""))
                self.assertNotIn("Post by", str(parts))
                if "image" in extra:
                    self.assertEqual(parts[1]["items"][0]["media"]["url"], image)

    def test_tumblr_heading_rejects_mentions_and_unsafe_destinations(self):
        url = "https://example.tumblr.com/post/123"
        for handle in (None, 123, "@everyone", "here", "@bad](https://evil.example)", "<@123>"):
            with self.subTest(handle=handle):
                payload = {"url": url, "authorHandle": handle, "authorName": "Post by @everyone"}
                header = serialized_container(build_tumblr_layout(payload))["components"][0]["content"]
                self.assertEqual(header, f"**[Tumblr]({url})**")
        for invalid in ("", "https://example.tumblr.com/", "https://evil.example/post/123", url + ") @everyone"):
            payload = {"url": invalid, "authorHandle": "@example", "authorUrl": "https://example.tumblr.com/"}
            parts = serialized_container(build_tumblr_layout(payload))["components"]
            self.assertEqual(parts[0]["content"], "**@example**")
            self.assertNotIn("](", str(parts))

    def test_tumblr_stats_follow_video_and_can_be_hidden_without_losing_post_time(self):
        payload = {
            "url": "https://lemonsweet.tumblr.com/post/823154073429852160",
            "authorHandle": "@lemonsweet",
            "authorUrl": "https://lemonsweet.tumblr.com/",
            "authorName": "Post by @lemonsweet · 1 video",
            "title": "Post by @lemonsweet · 1 video",
            "authorAvatar": "https://64.media.tumblr.com/avatar.pnj",
            "description": "My nephew sent me this video",
            "video": {"url": "https://64.media.tumblr.com/clip.mov"},
            "stats": "💬 19  🔁 2,838  ❤️ 5,005",
            "timestamp": "2026-07-25T23:08:18.000Z",
        }
        for enabled in (True, False):
            with self.subTest(show_stats=enabled):
                layout = build_tumblr_layout(payload, card_preferences=CardPreferences(show_stats=enabled))
                parts = serialized_container(layout)["components"]
                self.assertEqual([part["type"] for part in parts], [9, 12, 10, 14, 10] if enabled else [9, 12, 14, 10])
                self.assertEqual(parts[0]["accessory"]["media"]["url"], payload["authorAvatar"])
                self.assertEqual(
                    parts[0]["components"][0]["content"],
                    f"**[@lemonsweet]({payload['url']})**\n{payload['description']}",
                )
                self.assertNotIn("Post by", str(parts))
                self.assertEqual(parts[1]["items"][0]["media"]["url"], payload["video"]["url"])
                self.assertIn("<t:1785020898:R>", parts[-1]["content"])
                for count in ("2,838", "5,005"):
                    self.assertEqual(str(parts).count(count), int(enabled))
                if enabled:
                    self.assertIn("<:comment:1526254715250282506> 19", parts[2]["content"])

    def test_tumblr_video_is_the_only_gallery_item_when_a_poster_is_available(self):
        poster = "https://44.media.tumblr.com/post/frame.jpg"
        video = "https://64.media.tumblr.com/post/s720/clip.mov"
        payload = {
            "title": "Post by @lemonsweet · 1 video",
            "url": "https://lemonsweet.tumblr.com/post/823154073429852160",
            "description": "19 replies · My nephew sent me this video",
            "image": poster,
            "video": {"url": video, "width": 1440, "height": 1080, "thumbnail": poster},
        }
        components = serialized_container(build_tumblr_layout(payload))["components"]
        self.assertIn(payload["description"], str(components))
        self.assertEqual(
            [item["media"]["url"] for c in components if c["type"] == 12 for item in c["items"]],
            [video],
        )

    def test_tumblr_card_keeps_blog_context_gallery_notes_and_timestamp(self):
        payload = {
            "title": "TitleKnown",
            "description": "A complete Tumblr post summary.",
            "url": "https://titleknown.tumblr.com/post/801061841418780672",
            "authorName": "TitleKnown",
            "authorHandle": "@titleknown",
            "authorUrl": "https://titleknown.tumblr.com/",
            "authorAvatar": "https://64.media.tumblr.com/avatar.pnj",
            "images": [
                "https://64.media.tumblr.com/first.jpg",
                "https://64.media.tumblr.com/second.jpg",
            ],
            "stats": "\U0001f4dd 887 notes",
            "context": "#writing #classics #jokes",
            "timestamp": "2026-05-29T18:34:20Z",
        }

        container = serialized_container(build_tumblr_layout(payload))
        rendered = str(container)
        header = container["components"][0]["components"][0]["content"]
        gallery = container["components"][1]

        self.assertEqual(header.splitlines()[0], f"**[@titleknown]({payload['url']})**")
        self.assertEqual(header.count("@titleknown"), 1)
        self.assertIn("A complete Tumblr post summary.", header)
        self.assertNotIn("###", header)
        self.assertIn("<:note:1527889882746323094> 887 notes", rendered)
        self.assertIn("#writing #classics #jokes", container["components"][2]["content"])
        self.assertIn("1527868615393546400", rendered)
        self.assertIn("<t:", rendered)
        self.assertEqual(
            [item["media"]["url"] for item in gallery["items"]],
            payload["images"],
        )
    def test_twitch_clip_card_keeps_game_clip_credit_stats_and_playable_media(self):
        payload = {
            "title": "Linus is gonna retire soon",
            "url": "https://clips.twitch.tv/GoodGoodWaffleTwitchRaid",
            "authorName": "LinusTech",
            "authorHandle": "@linustech",
            "authorUrl": "https://www.twitch.tv/linustech",
            "authorAvatar": "https://static-cdn.jtvnw.net/profile.png",
            "video": {
                "url": "https://d1ndex63qxojbr.cloudfront.net/clip/index.mp4",
                "width": 1280,
                "height": 720,
                "thumbnail": "https://static-cdn.jtvnw.net/clip.jpg",
            },
            "context": "Talk Shows & Podcasts · Clipped by Nugrun · 30s",
            "stats": "\U0001f441\ufe0f 228.2K views",
            "timestamp": "2019-10-01T20:15:47Z",
        }

        container = serialized_container(build_twitch_layout(payload))
        header = container["components"][0]["components"][0]["content"]
        gallery = container["components"][1]
        footer = container["components"][-1]["content"]

        self.assertIn(
            "**[LinusTech](https://www.twitch.tv/linustech)**",
            header,
        )
        self.assertNotIn("@linustech", header)
        self.assertNotIn("Talk Shows & Podcasts", header)
        self.assertEqual(
            container["components"][2]["content"],
            "-# <:views:1526255708683636896> 228.2K views · "
            "Talk Shows & Podcasts · Clipped by Nugrun · 30s",
        )
        self.assertIn("<:twitch:1527868614269468852>", footer)
        self.assertNotIn("\U0001f7e3", footer)
        self.assertEqual(
            gallery["items"][0]["media"]["url"],
            payload["video"]["url"],
        )

    # Shape the Worker's handleChannel sends for a live channel: the stream
    # title, then "<category> · LIVE" and the channel bio in the description.
    XQC_LIVE_TITLE = (
        "🟢LIVE🟢CLICK🟢[DRAMA]🟢NEWS🟢*REACT*🟢(GAMES)🟢#1 — IDK?! ~_~ ⭐️"
    )

    def xqc_live_payload(self, **overrides):
        payload = {
            "title": self.XQC_LIVE_TITLE,
            "description": (
                "Just Chatting · LIVE\n\n"
                "THE BEST AT ABSOLUTELY EVERYTHING. THE JUICER. LEADER OF THE JUICERS."
            ),
            "url": "https://www.twitch.tv/xqc",
            "siteName": "FixEmbed • Twitch",
            "authorName": "xQc",
            "authorHandle": "@xqc",
            "authorUrl": "https://www.twitch.tv/xqc",
            "authorAvatar": "https://static-cdn.jtvnw.net/jtv_user_pictures/xqc.png",
            "image": "https://static-cdn.jtvnw.net/previews-ttv/live_user_xqc-1280x720.jpg",
            "timestamp": "2026-12-21T15:02:11Z",
            "stats": "\U0001f441\ufe0f 52.3K watching",
            "platform": "twitch",
        }
        payload.update(overrides)
        return payload

    def test_twitch_live_card_shows_plain_title_and_compact_live_category(self):
        payload = self.xqc_live_payload()

        container = serialized_container(build_twitch_layout(payload))
        header_section = container["components"][0]
        header = header_section["components"][0]["content"]
        gallery = container["components"][1]
        metadata = container["components"][2]["content"]
        footer = container["components"][-1]["content"]
        identity, title_line = header.split("\n")

        self.assertEqual(identity, "**[xQc](https://www.twitch.tv/xqc)**")
        self.assertNotIn("https://www.twitch.tv/xqc", title_line)
        self.assertNotIn("###", title_line)
        # Discord renders "\X" as a literal X, so unescaping gives what users see.
        self.assertEqual(
            re.sub(r"\\(.)", r"\1", title_line),
            self.XQC_LIVE_TITLE,
        )
        self.assertNotRegex(title_line, r"(?<!\\)[*_~`|]")
        self.assertNotIn("THE JUICER", str(container))
        self.assertEqual(
            metadata,
            "-# <:views:1526255708683636896> 52.3K watching · LIVE · Just Chatting",
        )
        self.assertEqual(
            header_section["accessory"]["media"]["url"],
            payload["authorAvatar"],
        )
        self.assertEqual(gallery["items"][0]["media"]["url"], payload["image"])
        self.assertIn("<:twitch:1527868614269468852>", footer)
        self.assertIn("<t:", footer)

    def test_twitch_live_card_without_category_keeps_live_badge(self):
        payload = self.xqc_live_payload(
            description="LIVE\n\nTHE JUICER.",
            title="just chatting @everyone",
        )

        container = serialized_container(build_twitch_layout(payload))
        header = container["components"][0]["components"][0]["content"]

        self.assertNotIn("@everyone", header)
        self.assertIn("just chatting @\u200beveryone", header)
        self.assertNotIn("THE JUICER", str(container))
        self.assertEqual(
            container["components"][2]["content"],
            "-# <:views:1526255708683636896> 52.3K watching · LIVE",
        )

    def test_twitch_offline_channel_card_keeps_linked_title_and_bio(self):
        payload = self.xqc_live_payload(
            title="xQc on Twitch",
            description="Channel offline\n\nTHE JUICER.",
            image="https://static-cdn.jtvnw.net/jtv_user_pictures/xqc-banner.png",
            timestamp=None,
            stats=None,
        )

        container = serialized_container(build_twitch_layout(payload))
        header = container["components"][0]["components"][0]["content"]

        self.assertEqual(
            header,
            "**[xQc](https://www.twitch.tv/xqc)**\n"
            "### [xQc on Twitch](https://www.twitch.tv/xqc)\n"
            "Channel offline\n\nTHE JUICER.",
        )
        self.assertEqual(
            container["components"][1]["items"][0]["media"]["url"],
            payload["image"],
        )

    def test_twitch_vod_keeps_linked_title_even_when_description_mentions_live(self):
        payload = self.xqc_live_payload(
            title="[DROPS] yesterday's stream",
            url="https://www.twitch.tv/videos/2819823618",
            description="Just Chatting · LIVE",
            stats="\U0001f441\ufe0f 1.2M views",
        )

        container = serialized_container(build_twitch_layout(payload))
        header = container["components"][0]["components"][0]["content"]

        self.assertIn(
            "### [[DROPS] yesterday's stream]"
            "(https://www.twitch.tv/videos/2819823618)",
            header,
        )
        self.assertIn("Just Chatting · LIVE", header)


class DeviantArtRetrievalTests(unittest.IsolatedAsyncioTestCase):
    async def test_fetches_directly_without_depending_on_the_blocked_worker(self):
        source_url = (
            "https://www.deviantart.com/team/art/"
            "Fella-Celebrates-100k-971957229"
        )
        payload = {
            "title": "Fella Celebrates 100k",
            "description": "A milestone artwork.",
            "url": source_url,
            "authorName": "Team",
            "authorHandle": "@team",
            "authorUrl": "https://www.deviantart.com/team",
            "image": (
                "https://images-wixmp-ed30a86b8c4ca887773594c2.wixmp.com/"
                "fella.png?token=signed"
            ),
            "timestamp": "2023-07-14T21:32:03+00:00",
            "platform": "deviantart",
        }

        direct_fetch = AsyncMock(return_value=payload)
        with patch(
            'fixembed.platforms.deviantart.fetch_deviantart_payload',
            direct_fetch,
        ):
            layout = await fetch_deviantart_layout(source_url)

        direct_fetch.assert_awaited_once_with(source_url)
        rendered = str(serialized_container(layout))
        self.assertIn("Fella Celebrates 100k", rendered)
        self.assertIn("<:deviantart:1528150711089500180>", rendered)

    def test_normalizes_signed_media_stats_timestamp_and_safety(self):
        source_url = (
            "https://www.deviantart.com/team/art/"
            "Fella-Celebrates-100k-971957229"
        )
        signed_image = (
            "https://images-wixmp-ed30a86b8c4ca887773594c2.wixmp.com/"
            "fella.png?token=signed-value"
        )
        signed_avatar = (
            "https://a.deviantart.net/avatars/t/e/team.gif?cache=version"
        )
        payload = normalize_deviantart_oembed_payload(
            source_url,
            {
                "type": "photo",
                "title": "Fella Celebrates 100k",
                "description": "A milestone artwork.",
                "url": signed_image,
                "author_name": "Team",
                "author_url": "https://www.deviantart.com/team",
                "safety": "mature",
                "pubdate": "2023-07-14T14:32:03-07:00",
                "community": {
                    "statistics": {
                        "_attributes": {
                            "views": "632165",
                            "favorites": "1315",
                            "comments": "354",
                        }
                    }
                },
            },
            author_avatar_url=signed_avatar,
        )

        self.assertEqual(payload["image"], signed_image)
        self.assertEqual(payload["authorAvatar"], signed_avatar)
        self.assertEqual(payload["authorHandle"], "@team")
        self.assertIn("632.2K views", payload["stats"])
        self.assertEqual(payload["timestamp"], "2023-07-14T21:32:03+00:00")
        self.assertTrue(payload["sensitive"])
        self.assertIn(signed_avatar, str(serialized_container(
            build_deviantart_layout(payload)
        )))

    def test_escapes_deviation_text_before_rendering_discord_markdown(self):
        payload = {
            "title": "[unsafe](https://example.com) @everyone",
            "description": "**bold** <@123>",
            "url": "https://www.deviantart.com/team/art/example-123",
            "authorName": "__Team__",
            "authorHandle": "@team",
            "authorUrl": "https://www.deviantart.com/team",
        }

        rendered = str(serialized_container(build_deviantart_layout(payload)))

        self.assertIn(r"\[unsafe]", rendered)
        self.assertNotIn("**bold**", rendered)
        self.assertNotIn("__Team__", rendered)
        self.assertNotIn("@everyone", rendered)
        self.assertNotIn("<@123>", rendered)

    def test_kabuvee_fixture_renders_complete_v2_card(self):
        avatar = (
            "https://a.deviantart.net/avatars/k/a/"
            "kabuvee.jpg?version=1"
        )
        payload = {
            "title": "Lunar eclipse",
            "description": "Artwork by Kabuvee.",
            "url": (
                "https://www.deviantart.com/kabuvee/art/"
                "Lunar-eclipse-991658138"
            ),
            "authorName": "Kabuvee",
            "authorHandle": "@kabuvee",
            "authorUrl": "https://www.deviantart.com/kabuvee",
            "authorAvatar": avatar,
            "image": (
                "https://images-wixmp-ed30a86b8c4ca887773594c2."
                "wixmp.com/lunar.jpg?token=signed"
            ),
            "stats": "👁️ 510K views  ❤️ 428 favorites  💬 11 comments",
            "timestamp": "2023-11-01T05:47:46+00:00",
        }

        component = serialized_container(build_deviantart_layout(payload))
        rendered = str(component)

        self.assertEqual(component["type"], 17)
        self.assertEqual(
            component["components"][0]["accessory"]["media"]["url"],
            avatar,
        )
        self.assertIn("510K views", rendered)
        self.assertIn("<:deviantart:1528150711089500180>", rendered)
        self.assertIn("<t:1698817666:R>", rendered)
