"""Error codes shared by REST and MCP: messages read "<CODE>: <text>"."""

HTTP_STATUS = {
    "UNAUTHENTICATED": 401,
    "FORBIDDEN": 403,
    "NOT_FOUND": 404,
    "INVALID_INPUT": 422,
    "CONFLICT": 409,
    "DUPLICATE": 409,
    "BUDGET_EXCEEDED": 429,
    "LEASE_EXPIRED": 409,
    "RATE_LIMITED": 429,
    "UPSTREAM": 502,
}


class ProdoxError(Exception):
    def __init__(self, code: str, message: str):
        if code not in HTTP_STATUS:
            raise ValueError(f"unknown error code {code}")
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message

    @property
    def status(self) -> int:
        return HTTP_STATUS[self.code]
