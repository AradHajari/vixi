"""HNP tools served by the node (`tool.invoke`)."""


class ToolError(Exception):
    """A tool-level failure, reported as `tool.result{ok:false, result:{error:{code,message}}}`."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code, self.message = code, message
