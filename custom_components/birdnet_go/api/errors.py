"""Exceptions raised by the BirdNET-Go client (architecture.md §5.3).

Messages name the endpoint path and the status. They never contain the
server's host, query strings, the password or cookie values.
"""

from __future__ import annotations


class BirdNetGoError(Exception):
    """Base class of every error the client raises."""


class BirdNetGoConnectionError(BirdNetGoError):
    """The server could not be reached: DNS, refused, reset, TLS, dropped stream."""


class BirdNetGoTimeoutError(BirdNetGoConnectionError):
    """A request or a stream read took too long."""


class BirdNetGoAuthError(BirdNetGoError):
    """Login was rejected, or a 401 came back with no way left to sign in."""


class BirdNetGoAuthUnsupportedError(BirdNetGoAuthError):
    """The server needs a sign-in but offers only OAuth providers."""


class BirdNetGoRateLimitError(BirdNetGoError):
    """The server answered 429."""

    def __init__(self, message: str, retry_after: float | None = None) -> None:
        super().__init__(message)
        self.retry_after = retry_after


class BirdNetGoResponseError(BirdNetGoError):
    """Any other 4xx or 5xx answer."""

    def __init__(self, message: str, status: int) -> None:
        super().__init__(message)
        self.status = status


class BirdNetGoNotFoundError(BirdNetGoResponseError):
    """The server answered 404."""

    def __init__(self, message: str, status: int = 404) -> None:
        super().__init__(message, status)


class BirdNetGoRangeError(BirdNetGoResponseError):
    """The server answered 416: the requested byte range is outside the file."""

    def __init__(
        self, message: str, status: int = 416, content_range: str | None = None
    ) -> None:
        super().__init__(message, status)
        self.content_range = content_range


class BirdNetGoNotReadyError(BirdNetGoResponseError):
    """The server answered 503, for example a clip that is still being written."""

    def __init__(
        self, message: str, status: int = 503, retry_after: float | None = None
    ) -> None:
        super().__init__(message, status)
        self.retry_after = retry_after


class BirdNetGoParseError(BirdNetGoError):
    """The top level of a response body does not have the expected shape."""
