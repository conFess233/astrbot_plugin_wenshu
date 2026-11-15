"""可安全展示给用户的业务异常。"""


class WenshuError(Exception):
    """可以安全展示的错误，不携带外部原始异常。"""
