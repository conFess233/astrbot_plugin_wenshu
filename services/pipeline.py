"""消息处理流程：规则筛选 → 意图判定 → 响应 → 发送与摘要记录。"""

import asyncio

from astrbot.api import logger

from ..models.errors import WenshuError
from ..models.run import Run
from .engine import Engine
from .host import Host, message_text
from .records import Records
from .settings import candidates, requires_detection, resolve, validate


def describe_error(exc: BaseException, *, timeout: str, fallback: str) -> str:
    """把异常转换为可展示的原因；未知异常不回显原始内容。"""
    if isinstance(exc, WenshuError):
        return str(exc)
    if isinstance(exc, TimeoutError):
        return timeout
    return fallback


class Pipeline:
    """聊天与试运行共用的准入、执行和记录入口。"""

    def __init__(self, context, config, records: Records):
        self.config = config
        self.host = Host(context)
        self.engine = Engine(context, self.host)
        self.records = records
        self.active: set = set()
        self.tasks: set = set()
        self.closed = False

    def snapshot(self) -> dict:
        """返回经过校验的独立配置快照，运行中的任务不受后续保存影响。"""
        return validate(dict(self.config))

    def acquire(self, key, limit: int) -> None:
        if self.closed:
            raise WenshuError("插件正在停用")
        if key in self.active:
            raise WenshuError("正在生成，请稍候")
        if len(self.active) >= limit:
            raise WenshuError("文枢当前繁忙，请稍后重试")
        self.active.add(key)
        self.tasks.add(asyncio.current_task())

    def release(self, key) -> None:
        self.active.discard(key)
        self.tasks.discard(asyncio.current_task())

    async def record(self, run: Run, status: str, cfg: dict, **extra) -> None:
        await self.records.add(run.to_record(status, **extra), cfg["record_limit"])

    async def handle(self, event) -> None:
        """检测候选并独立生成文案；普通消息保持原有流程。"""
        if (
            self.closed
            or event.get_platform_name() != "aiocqhttp"
            or event.is_stopped()
            or str(event.get_sender_id()) == str(event.get_self_id())
        ):
            return
        cfg = None
        run = Run()
        key = (event.unified_msg_origin, str(event.get_sender_id()))
        acquired = False
        committed = False  # 已停止事件并向用户发过消息，不能再交回普通聊天
        send_attempted = False
        status, reason = "failed", ""
        try:
            cfg = self.snapshot()
            message = message_text(event)
            matches = await asyncio.to_thread(
                candidates,
                cfg,
                message,
                is_group=bool(event.get_group_id()),
                awake=event.is_at_or_wake_command,
            )
            if not matches:
                return
            self.acquire(key, cfg["max_concurrency"])
            acquired = True
            async with asyncio.timeout(cfg["task_timeout"]):
                needs_history = matches[0]["mode"] == "generate" or requires_detection(
                    matches[0]
                )
                history = await self.host.history(event, cfg) if needs_history else []
                decision = await self.engine.decide(
                    cfg, matches, message, history, str(event.get_sender_id()), run
                )
                if decision["status"] == "no_match":
                    status = "no_match"
                    return
                if run.selected["mode"] == "generate" and cfg["ack_text"]:
                    committed = await self._acknowledge(event, cfg["ack_text"])
                body = await self.engine.respond(
                    event, cfg, decision, message, history, run
                )
                status = "degraded" if run.degraded else "success"
                # 检测和生成期间保持事件可继续；仅在确定要发送时停止。
                event.stop_event()
                send_attempted = True
                await event.send(event.plain_result(body))
        except asyncio.CancelledError:
            if acquired:
                event.stop_event()
            raise
        except Exception as exc:  # noqa: BLE001 -- 宿主边界隔离异常，原始载荷不回显
            reason = describe_error(
                exc, timeout="任务超时", fallback="执行失败，请检查宿主日志"
            )
            logger.warning("文枢：任务未正常完成，类型=%s", type(exc).__name__)
            if send_attempted:
                status, reason = "send_unknown", "发送结果未知，未重试，也未交回主聊天"
                return
            if cfg is None:
                return  # 配置无效时不误拦所有普通消息，管理页可查看校验错误。
            policy = (
                resolve(cfg, run.selected)["failure_policy"]
                if run.selected
                else cfg["failure_policy"]
            )
            if policy == "passthrough" and not committed:
                status = "passthrough"
                return
            event.stop_event()
            await event.send(event.plain_result("文枢：" + reason))
        finally:
            if acquired:
                self.release(key)
                await self.record(run, status, cfg, reason=reason)

    async def _acknowledge(self, event, text: str) -> bool:
        """发送受理回执；失败只记录，不影响正文生成。"""
        event.stop_event()
        try:
            await event.send(event.plain_result(text))
        except Exception as exc:  # noqa: BLE001 -- 回执失败不应中断正文生成
            logger.warning("文枢：受理回执发送失败，类型=%s", type(exc).__name__)
        return True

    async def close(self) -> None:
        self.closed = True
        tasks = list(self.tasks - {asyncio.current_task()})
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self.active.clear()
