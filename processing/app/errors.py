class ProcessingError(Exception):
    """code is stable and machine readable; transient errors are worth retrying."""

    def __init__(self, code: str, message: str, *, transient: bool = False, status: int = 422):
        super().__init__(message)
        self.code, self.message, self.transient, self.status = code, message, transient, status
