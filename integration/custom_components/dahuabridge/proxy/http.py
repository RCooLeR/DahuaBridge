from __future__ import annotations

import logging
from collections.abc import Mapping, Sequence
from typing import Any

import aiohttp
from aiohttp import ClientError, web
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from ..api.client import redact_url_for_log

_LOGGER = logging.getLogger(__name__)
_STREAM_TIMEOUT = (
    aiohttp.ClientTimeout(total=None, sock_connect=10, sock_read=30)
    if hasattr(aiohttp, "ClientTimeout")
    else None
)


async def proxy_stream(
    request: web.Request,
    hass: HomeAssistant,
    upstream_url: str,
    headers: Mapping[str, str] | None = None,
) -> web.StreamResponse:
    return await proxy_first_available_stream(request, hass, [upstream_url], headers=headers)


async def proxy_first_available_stream(
    request: web.Request,
    hass: HomeAssistant,
    upstream_urls: Sequence[str],
    headers: Mapping[str, str] | None = None,
) -> web.StreamResponse:
    session = async_get_clientsession(hass)
    request_kwargs: dict[str, Any] = {"headers": headers, "allow_redirects": False}
    if _STREAM_TIMEOUT is not None:
        request_kwargs["timeout"] = _STREAM_TIMEOUT
    for upstream_url in upstream_urls:
        safe_url = redact_url_for_log(upstream_url)
        try:
            async with session.get(upstream_url, **request_kwargs) as upstream:
                if upstream.status >= 300:
                    body = (await upstream.text())[:512]
                    _LOGGER.warning(
                        "DahuaBridge timeframe stream failed: GET %s returned %s: %s",
                        safe_url,
                        upstream.status,
                        body,
                    )
                    continue

                return await stream_upstream_response(request, upstream)
        except ClientError as err:
            _LOGGER.warning(
                "DahuaBridge timeframe stream failed: GET %s raised %r",
                safe_url,
                err,
            )
    return json_error(502, "Bridge timeframe stream request failed")


async def stream_upstream_response(
    request: web.Request,
    upstream: Any,
) -> web.StreamResponse:
    response = web.StreamResponse(
        status=200,
        headers={
            "Cache-Control": "no-store",
            "Content-Type": upstream.headers.get(
                "Content-Type",
                "multipart/x-mixed-replace",
            ),
            "X-Accel-Buffering": "no",
        },
    )
    await response.prepare(request)
    async for chunk in upstream.content.iter_chunked(64 * 1024):
        if chunk:
            await response.write(chunk)
    await response.write_eof()
    return response


def json_error(status: int, message: str) -> web.Response:
    return web.json_response({"error": message}, status=status)
