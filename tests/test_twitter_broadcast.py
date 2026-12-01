import unittest
from unittest.mock import AsyncMock, patch

import discord

from fixembed import cards
from fixembed.links import (
    build_automatic_url,
    build_fixembed_url,
    extract_supported_links,
    twitter_broadcast_id,
)
from fixembed.platforms.twitter import build_twitter_layout
from fixembed.presentation.preferences import CardPreferences

BROADCAST_ID = "2ybpzvlpKYJlnP"
CANONICAL = f"https://x.com/i/broadcasts/{BROADCAST_ID}"
THUMBNAIL = (
    "https://prod-fastly-p.video.pscp.tv/Transcoding/v1/live_thumbnail/pdxa/"
    f"eyJkIjowfQ/{BROADCAST_ID}/latest.jpg?token=abc&service=proxsee&digest=xyz"
)

# What the Worker's /api/embed returns as `data` for a live broadcast.
LIVE_PAYLOAD = {
    "title": "@SpaceXSI",
    "description": "Groktimus Diablo IV Livestream\n\n🔴 LIVE now on X",
    "url": CANONICAL,
    "siteName": "FixEmbed • 𝕏 Twitter • 🔴 LIVE",
    "authorName": "SpaceX Super Intelligence",
    "authorHandle": "@SpaceXSI",
    "authorUrl": "https://x.com/SpaceXSI",
    "authorAvatar": "https://pbs.twimg.com/profile_images/2108973816865067008/eES3dbLy.jpg",
    "image": THUMBNAIL,
    "mediaDescriptions": ["Groktimus Diablo IV Livestream"],
    "platform": "twitter",
    "timestamp": "2026-12-01T18:31:38.900Z",
    "stats": "👁 54.2K",
    "sections": [],
}


class TwitterBroadcastLinkTests(unittest.TestCase):
    def test_broadcast_links_on_every_x_host_convert_to_the_canonical_x_url(self):
        text = " ".join(
            [
                f"https://x.com/i/broadcasts/{BROADCAST_ID}",
                f"https://twitter.com/i/broadcasts/{BROADCAST_ID}?s=20",
                f"https://www.x.com/i/broadcasts/{BROADCAST_ID}/",
                f"https://mobile.twitter.com/i/broadcasts/{BROADCAST_ID}",
                f"https://mobile.x.com/i/broadcasts/{BROADCAST_ID}",
                f"https://fixupx.com/i/broadcasts/{BROADCAST_ID}",
                f"https://fxtwitter.com/i/broadcasts/{BROADCAST_ID}",
                f"https://vxtwitter.com/i/broadcasts/{BROADCAST_ID}",
            ]
        )

        links = extract_supported_links(text)

        self.assertEqual(len(links), 8)
        for link in links:
            self.assertEqual(link.service, "Twitter")
            self.assertEqual(link.canonical_url, CANONICAL)
            self.assertEqual(link.display_text, "Twitter • Live broadcast")
            self.assertIsNone(link.language)
            self.assertIsNone(link.mode)

    def test_wrapped_fixembed_broadcast_link_is_recognized(self):
        wrapped = (
            "https://fixembed.app/embed?url=https%3A%2F%2Fx.com%2Fi%2Fbroadcasts%2F"
            f"{BROADCAST_ID}&v=154"
        )
        links = extract_supported_links(wrapped, include_fixembed=True)
        self.assertEqual([link.canonical_url for link in links], [CANONICAL])

    def test_lookalike_and_malformed_broadcast_links_are_ignored(self):
        text = " ".join(
            [
                f"https://notx.com/i/broadcasts/{BROADCAST_ID}",
                f"https://x.com.example/i/broadcasts/{BROADCAST_ID}",
                "https://x.com/i/broadcasts/",
                "https://x.com/i/broadcasts/short",
                f"https://x.com/i/broadcasts/{BROADCAST_ID}/extra",
                f"https://x.com/i/spaces/{BROADCAST_ID}",
                f"https://example.com/x.com/i/broadcasts/{BROADCAST_ID}",
            ]
        )
        self.assertEqual(extract_supported_links(text), [])
        self.assertIsNone(twitter_broadcast_id("https://x.com/jack/status/20"))

    def test_status_links_keep_their_existing_behaviour(self):
        links = extract_supported_links(
            "https://twitter.com/jack/status/20/ja https://x.com/jack/status/20/gallery"
        )
        self.assertEqual(
            [(link.canonical_url, link.display_text, link.language, link.mode) for link in links],
            [
                ("https://x.com/jack/status/20", "Twitter • jack", "ja", None),
                ("https://x.com/jack/status/20", "Twitter • jack", None, "gallery"),
            ],
        )
        self.assertEqual(
            build_automatic_url(links[0], twitter_provider="fxtwitter"),
            "https://fxtwitter.com/jack/status/20/ja",
        )
        self.assertEqual(
            extract_supported_links("https://mobile.twitter.com/jack/status/20"), []
        )

    def test_broadcasts_always_use_fixembed_even_with_the_fxtwitter_switch(self):
        link = extract_supported_links(f"https://x.com/i/broadcasts/{BROADCAST_ID}")[0]
        expected = build_fixembed_url(link, "balanced")
        self.assertTrue(expected.startswith("https://fixembed.app/embed?url=https%3A%2F%2Fx.com%2Fi%2Fbroadcasts%2F"))
        for provider in ("fixembed", "fxtwitter", "fixupx"):
            with self.subTest(provider=provider):
                self.assertEqual(
                    build_automatic_url(link, "balanced", provider), expected
                )


class TwitterBroadcastCardTests(unittest.IsolatedAsyncioTestCase):
    def test_broadcast_card_shows_host_title_live_status_views_and_thumbnail(self):
        converted_url = build_fixembed_url(
            extract_supported_links(CANONICAL)[0], "balanced"
        )
        container = build_twitter_layout(LIVE_PAYLOAD, converted_url).to_components()[0]
        header, gallery, stats = container["components"][:3]
        footer = container["components"][-1]
        header_text = header["components"][0]["content"]

        self.assertIn("**SpaceX Super Intelligence**", header_text)
        self.assertIn("[@SpaceXSI](https://x.com/SpaceXSI)", header_text)
        self.assertIn("Groktimus Diablo IV Livestream", header_text)
        self.assertIn("🔴 LIVE now on X", header_text)
        self.assertEqual(
            header["accessory"]["media"]["url"], LIVE_PAYLOAD["authorAvatar"]
        )
        self.assertEqual(gallery["items"][0]["media"]["url"], THUMBNAIL)
        self.assertEqual(
            gallery["items"][0]["description"], "Groktimus Diablo IV Livestream"
        )
        self.assertIn("54.2K", stats["content"])
        self.assertIn(f"[X]({CANONICAL})", footer["content"])
        self.assertIn(f"[FixEmbed]({converted_url})", footer["content"])
        self.assertIn("<t:1796149898:R>", footer["content"])

    async def test_bot_requests_the_broadcast_card_from_the_worker(self):
        item = extract_supported_links(CANONICAL)[0]
        with patch(
            "fixembed.cards.fetch_twitter_payload",
            AsyncMock(return_value=LIVE_PAYLOAD),
        ) as fetch:
            delivery = await cards.build_components_v2_link(
                item, {}, None, CardPreferences()
            )

        fetch.assert_awaited_once_with(CANONICAL, None, None)
        self.assertIsInstance(delivery.view, discord.ui.LayoutView)
        self.assertTrue(delivery.fallback_url.startswith("https://fixembed.app/embed?url="))
        rendered = str(delivery.view.to_components())
        self.assertIn("Groktimus Diablo IV Livestream", rendered)
        self.assertIn(THUMBNAIL, rendered)


if __name__ == "__main__":
    unittest.main()
