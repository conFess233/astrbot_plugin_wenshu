"""单次任务的执行状态与摘要记录结构。"""

import time
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime


@dataclass
class Run:
    """一次检测、检索与生成过程中累计的状态，只存在于内存。"""

    selected: dict | None = None
    detect_provider: str = ""
    generate_provider: str = ""
    tool_calls: int = 0
    search_calls: int = 0
    search_successes: int = 0
    kb_successes: int = 0
    sources: list = field(default_factory=list)
    stages: list = field(default_factory=list)
    tool_errors: list = field(default_factory=list)
    usage: dict = field(default_factory=dict)
    usage_calls: int = 0
    llm_calls: int = 0
    degraded: bool = False
    started: float = field(default_factory=time.monotonic)

    def collect_usage(self, response) -> None:
        """累计模型用量；供应商未返回用量时只计调用次数。"""
        self.llm_calls += 1
        usage = getattr(response, "usage", None)
        if usage is not None:
            self.usage_calls += 1
            for key in ("input_other", "input_cached", "output"):
                value = getattr(usage, key, None)
                if type(value) is int:
                    self.usage[key] = self.usage.get(key, 0) + value

    @property
    def usage_complete(self) -> bool:
        return bool(self.llm_calls) and self.usage_calls == self.llm_calls

    def to_record(self, status: str, *, test: bool = False, reason: str = "") -> dict:
        """生成可持久化的摘要；不含聊天、检索资料或正文。"""
        return {
            "id": uuid.uuid4().hex,
            "time": datetime.now(UTC).isoformat(),
            "preset_id": self.selected["id"] if self.selected else "",
            "preset_name": self.selected["name"] if self.selected else "",
            "detect_provider": self.detect_provider,
            "generate_provider": self.generate_provider,
            "duration_ms": round((time.monotonic() - self.started) * 1000),
            "tool_calls": self.tool_calls,
            "search_calls": self.search_calls,
            "search_successes": self.search_successes,
            "kb_successes": self.kb_successes,
            "usage": self.usage or None,
            "usage_complete": self.usage_complete,
            "status": status,
            "test": test,
            "reason": reason,
        }
