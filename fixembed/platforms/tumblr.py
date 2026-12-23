"""Build bot-authored Tumblr cards from FixEmbed metadata."""

from __future__ import annotations

import re
from typing import Any, Mapping, Optional

import discord

from fixembed.platforms.shared import (
    PlatformCardSpec,
    build_platform_layout,
    fetch_platform_payload,
)
from fixembed.presentation.footer import FooterBranding
from fixembed.presentation.preferences import CardPreferences

TUMBLR_SPEC = PlatformCardSpec(
    "tumblr",
    "Tumblr",
    0x35465C,
    "<:tumblr:1527868615393546400>",
    content_first=True,
    link_author_name_only=True,
    show_title=False,
)

_PERMALINK = re.compile(
    r"https://(?:(?:www\.)?tumblr\.com/[\w-]+|[\w-]+\.tumblr\.com/post)"
    r"/[0-9]+(?:/[\w~-][\w.%~-]*)?/?",
    re.ASCII | re.IGNORECASE,
)


def build_tumblr_layout(
    payload: Mapping[str, Any],
    converted_url: Optional[str] = None,
    footer_branding: Optional[FooterBranding] = None,
    card_preferences: Optional[CardPreferences] = None,
) -> discord.ui.LayoutView:
    source = str(payload.get("url") or "").strip()
    if not _PERMALINK.fullmatch(source):
        source = ""
    raw_handle = payload.get("authorHandle")
    handle = raw_handle.strip().removeprefix("@") if isinstance(raw_handle, str) else ""
    name = "Tumblr"
    if re.fullmatch(r"[A-Za-z0-9_-]+", handle) and handle.lower() not in {"everyone", "here"}:
        name = f"@{handle}"
    return build_platform_layout(
        {**payload, "url": source, "authorName": name, "authorUrl": source},
        TUMBLR_SPEC,
        converted_url,
        footer_branding,
        card_preferences,
    )


async def fetch_tumblr_layout(
    source_url: str,
    converted_url: Optional[str] = None,
    footer_branding: Optional[FooterBranding] = None,
    card_preferences: Optional[CardPreferences] = None,
    *,
    translation_language: Optional[str] = None,
) -> discord.ui.LayoutView:
    return build_tumblr_layout(
        await fetch_platform_payload(
            source_url,
            TUMBLR_SPEC.api_name,
            translation_language,
        ),
        converted_url,
        footer_branding,
        card_preferences,
    )
