"""解析模型输出：路由 JSON 与正文。"""

import json
import re

from ..models.errors import WenshuError

INSUFFICIENT = "[INSUFFICIENT_EVIDENCE]"


def strip_fence(value: str) -> str:
    """去掉整段包裹的 Markdown 代码块。"""
    value = value.strip()
    if value.startswith("```") and value.endswith("```"):
        value = value.split("\n", 1)[-1].rsplit("```", 1)[0].strip()
    return value


def parse_json(value: str) -> dict:
    try:
        result = json.loads(strip_fence(value), strict=False)
    except (ValueError, TypeError):
        raise WenshuError("模型返回的格式无效，请调整模型或提示词") from None
    if not isinstance(result, dict):
        raise WenshuError("模型必须返回 JSON 对象")
    return result


def parse_body(value) -> str:
    """提取正文；兼容旧模型的 {"body": ...} 包装。"""
    if not isinstance(value, str) or not value.strip():
        raise WenshuError("生成模型未返回正文")
    value = strip_fence(value)
    if value == INSUFFICIENT:
        raise WenshuError("可靠资料不足，无法完成本次文案")
    if value.startswith("{"):
        result = parse_json(value)
        if "body" not in result and "sufficient" not in result:
            return value
        if result.get("sufficient") is False:
            raise WenshuError("可靠资料不足，无法完成本次文案")
        if not isinstance(result.get("body"), str):
            raise WenshuError("生成模型未返回有效正文")
        value = result["body"].strip()
    return value


def paragraph_count(body: str) -> int:
    return len(re.split(r"\n\s*\n", body))


def finish_truncated(raw) -> bool:
    """判断供应商是否明确标记了长度截断。"""
    choices = (
        raw.get("choices", [])
        if isinstance(raw, dict)
        else getattr(raw, "choices", []) or []
    )
    finish = None
    if choices:
        first = choices[0]
        finish = (
            first.get("finish_reason")
            if isinstance(first, dict)
            else getattr(first, "finish_reason", None)
        )
    return finish == "length" or getattr(raw, "stop_reason", None) == "max_tokens"
