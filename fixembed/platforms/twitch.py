"""Build bot-authored Twitch cards from FixEmbed metadata."""

from __future__ import annotations

import re
from dataclasses import replace
from typing import Any, Mapping, Optional

import discord

from fixembed.platforms.shared import (
    PlatformCardSpec,
    build_platform_layout,
    fetch_platform_payload,
)
from fixembed.presentation.footer import FooterBranding
from fixembed.presentation.preferences import CardPreferences

TWITCH_SPEC = PlatformCardSpec(
    "twitch",
    "Twitch",
    0x9146FF,
    "<:twitch:1527868614269468852>",
    link_author_name_only=True,
    merge_context_with_stats=True,
)
TWITCH_LIVE_SPEC = replace(TWITCH_SPEC, plain_title=True)
_CHANNEL_URL = re.compile(r"^https://(?:www\.)?twitch\.tv/[A-Za-z0-9_]+/?$", re.I)


def _live_channel_payload(payload: Mapping[str, Any]) -> Optional[dict[str, Any]]:
    """Reshape the Worker's live channel data, or None for any other card.

    For a live channel the Worker sends "<category> · LIVE", a blank line, and
    the channel bio as the description. The live card drops the bio and shows
    LIVE and the category on the compact stats line instead.
    """
    if not _CHANNEL_URL.match(str(payload.get("url") or "").strip()):
        return None
    status = str(payload.get("description") or "").strip().split("\n\n", 1)[0]
    *category, badge = [part.strip() for part in status.split(" · ")]
    if badge != "LIVE":
        return None
    return {
        **payload,
        "description": "",
        "context": " · ".join(part for part in ("LIVE", *category) if part),
    }


def build_twitch_layout(
    payload: Mapping[str, Any],
    converted_url: Optional[str] = None,
    footer_branding: Optional[FooterBranding] = None,
    card_preferences: Optional[CardPreferences] = None,
) -> discord.ui.LayoutView:
    live_payload = _live_channel_payload(payload)
    return build_platform_layout(
        live_payload or payload,
        TWITCH_LIVE_SPEC if live_payload else TWITCH_SPEC,
        converted_url,
        footer_branding,
        card_preferences,
    )

async def fetch_twitch_layout(
    source_url: str,
    converted_url: Optional[str] = None,
    footer_branding: Optional[FooterBranding] = None,
    card_preferences: Optional[CardPreferences] = None,
    *,
    translation_language: Optional[str] = None,
) -> discord.ui.LayoutView:
    return build_twitch_layout(
        await fetch_platform_payload(
            source_url,
            TWITCH_SPEC.api_name,
            translation_language,
        ),
        converted_url,
        footer_branding,
        card_preferences,
    )
