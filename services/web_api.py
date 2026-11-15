"""管理视图接口：鉴权包装、配置读写、资源、记录与后台试运行。"""

import asyncio
import copy
import json
import uuid
from pathlib import Path
from types import SimpleNamespace

from astrbot.api import logger
from astrbot.api.web import error_response, json_response, request

from ..models.errors import WenshuError
from ..models.run import Run
from .pipeline import Pipeline, describe_error
from .settings import candidates, requires_detection, revision, text, validate

EXAMPLES_PATH = (
    Path(__file__).resolve().parents[1] / "resources" / "defaults" / "examples.json"
)
JOB_TTL = 300  # 试运行结果在内存中保留的秒数


class WebApi:
    """注册 `/<插件名>/<endpoint>` 路由；所有写入均在后端重新校验。"""

    def __init__(self, context, plugin_name: str, pipeline: Pipeline):
        self.context = context
        self.plugin_name = plugin_name
        self.pipeline = pipeline
        self.save_lock = asyncio.Lock()
        self.handlers: list = []
        self.jobs: dict = {}
        self.expiry: dict = {}

    def register(self) -> None:
        for endpoint, methods, handler in (
            ("settings", ["GET", "POST"], self.settings),
            ("resources", ["GET"], self.resources),
            ("records", ["GET"], self.records),
            ("test", ["POST"], self.test),
            ("test-result", ["GET"], self.test_result),
            ("test-cancel", ["POST"], self.test_cancel),
            ("examples", ["GET"], self.examples),
        ):
            guarded = self._guard(handler)
            self.handlers.append(guarded)
            self.context.register_web_api(
                f"/{self.plugin_name}/{endpoint}", guarded, methods, f"文枢 {endpoint}"
            )

    def _guard(self, handler):
        async def guarded():
            if not request.username:
                return error_response("请先登录 AstrBot Dashboard", status_code=401)
            if self.pipeline.closed:
                return error_response("插件已停用", status_code=503)
            try:
                return await handler()
            except WenshuError as exc:
                return error_response(str(exc))
            except Exception as exc:  # noqa: BLE001 -- 宿主边界隔离异常，原始载荷不回显
                # provider 原始异常可能带请求或凭证，仅记录类型。
                logger.error("文枢：管理 API 失败，类型=%s", type(exc).__name__)
                return error_response("操作失败，请检查配置和宿主日志", status_code=500)

        return guarded

    async def _payload(self) -> dict:
        payload = await request.json(default=None)
        if not isinstance(payload, dict):
            raise WenshuError("请求必须是 JSON 对象")
        return payload

    async def settings(self):
        config = self.pipeline.config
        if request.method == "GET":
            cfg = self.pipeline.snapshot()
            return json_response({"config": cfg, "revision": revision(cfg)})
        payload = await self._payload()
        cfg = validate(payload.get("config"))
        await self.pipeline.host.validate_references(cfg)
        async with self.save_lock:
            current = self.pipeline.snapshot()
            if payload.get("revision") != revision(current):
                return error_response(
                    "配置已被其他页面修改，请保留草稿并重新加载后合并", status_code=409
                )
            old = copy.deepcopy(dict(config))
            try:
                await asyncio.to_thread(config.save_config, cfg)
            except Exception:  # noqa: BLE001 -- 保存失败必须回滚内存快照
                config.clear()
                config.update(old)
                raise WenshuError("保存失败，旧配置和当前页面草稿均保留") from None
            logger.info("文枢：配置已保存，预设=%d", len(cfg["presets"]))
            return json_response({"config": cfg, "revision": revision(cfg)})

    async def resources(self):
        host = self.pipeline.host
        result = await host.resources()
        umo = request.query.get("umo", "")
        if umo:
            text(umo, "会话标识", 300)
            result["search"] = host.search_status(host.profile(umo))
        return json_response(result)

    async def records(self):
        return json_response({"items": copy.deepcopy(self.pipeline.records.items)})

    async def examples(self):
        data = await asyncio.to_thread(EXAMPLES_PATH.read_text, encoding="utf-8-sig")
        return json_response(json.loads(data))

    def _history(self, payload: dict, cfg: dict) -> list:
        history = payload.get("history", []) if cfg["include_history"] else []
        if not isinstance(history, list) or len(history) > cfg["history_messages"]:
            raise WenshuError("手工历史数量超限")
        total = 0
        for row in history:
            if not isinstance(row, dict):
                raise WenshuError("历史应为包含 sender、text 的对象列表")
            text(row.get("sender"), "发送者", 200)
            total += len(text(row.get("text"), "历史正文", cfg["history_chars"]))
        if total > cfg["history_chars"]:
            raise WenshuError("手工历史总长度超限")
        return history

    async def test(self):
        payload = await self._payload()
        cfg = validate(payload.get("config"))
        message = text(payload.get("message"), "模拟消息", 2000)
        mode = payload.get("mode", "rules")
        if mode not in ("rules", "detect", "full"):
            raise WenshuError("测试模式无效")
        is_group, awake = payload.get("is_group", True), payload.get("awake", True)
        if type(is_group) is not bool or type(awake) is not bool:
            raise WenshuError("群聊与唤醒标记必须是布尔值")
        matches = await asyncio.to_thread(
            candidates, cfg, message, is_group=is_group, awake=awake
        )
        result = {
            "candidates": [
                {"id": p["id"], "name": p["name"], "patterns": p["patterns"]}
                for p in matches
            ],
            "draft": True,
            "history_source": "手工输入",
            "body": "",
        }
        if mode == "rules" or not matches:
            return json_response(result)
        needs_detection = requires_detection(matches[0])
        may_generate = (
            any(p["mode"] == "generate" for p in matches)
            if needs_detection
            else matches[0]["mode"] == "generate"
        )
        paid = needs_detection or (mode == "full" and may_generate)
        if paid and payload.get("confirm_cost") is not True:
            raise WenshuError("付费测试前必须确认模型调用费用")
        await self.pipeline.host.validate_references(cfg)
        history = self._history(payload, cfg)
        sender = text(payload.get("sender", "test-user"), "模拟用户", 200)
        umo = text(payload.get("umo", ""), "会话标识", 300)
        if mode == "full" and may_generate and not umo:
            raise WenshuError(
                "完整试运行需要实际会话标识，以解析其配置和人格；可用 /sid 查看"
            )
        owner = request.username
        key = ("web-test", owner)
        # 草稿可能调高并发，准入上限取草稿与已保存配置中较小者。
        limit = min(cfg["max_concurrency"], self.pipeline.snapshot()["max_concurrency"])
        self.pipeline.acquire(key, limit)
        self.pipeline.tasks.discard(asyncio.current_task())
        job_id = uuid.uuid4().hex
        job = {"owner": owner, "status": "running", "stages": []}
        self.jobs[job_id] = job
        context = SimpleNamespace(
            cfg=cfg,
            matches=matches,
            message=message,
            history=history,
            sender=sender,
            umo=umo,
            mode=mode,
            key=key,
        )
        # 视图网关限时 60 秒；耗时测试在独立任务中执行，正文仅暂存内存。
        job["task"] = asyncio.create_task(
            self._run_test(job_id, job, result, context), name=f"wenshu-test-{job_id}"
        )
        self.pipeline.tasks.add(job["task"])
        return json_response({"job_id": job_id})

    async def _run_test(self, job_id, job, result, ctx):
        run = Run()
        job["stages"] = run.stages  # 轮询时可看到实时阶段
        status, reason = "failed", ""
        # 仅提供读取配置和身份所需的对象；不存在发送方法，不可能向 QQ 发送。
        event = SimpleNamespace(
            unified_msg_origin=ctx.umo,
            get_sender_id=lambda: ctx.sender,
            get_platform_name=lambda: "aiocqhttp",
        )
        engine = self.pipeline.engine
        try:
            async with asyncio.timeout(ctx.cfg["task_timeout"]):
                decision = await engine.decide(
                    ctx.cfg, ctx.matches, ctx.message, ctx.history, ctx.sender, run
                )
                result["decision"] = decision
                status = decision["status"]
                if ctx.mode == "full" and status == "matched":
                    status = "failed"
                    result["body"] = await engine.respond(
                        event, ctx.cfg, decision, ctx.message, ctx.history, run
                    )
                    status = "degraded" if run.degraded else "success"
                result.update(
                    status=status,
                    stages=run.stages,
                    sources=run.sources,
                    selected=run.selected["name"] if run.selected else "",
                    detect_provider=run.detect_provider,
                    generate_provider=run.generate_provider,
                    tool_calls=run.tool_calls,
                    usage=run.usage or None,
                    usage_complete=run.usage_complete,
                )
                job.update(status="done", result=result)
        except asyncio.CancelledError:
            status = "cancelled"
            reason = job.get("cancel_reason") or "插件停用，试运行已取消"
            job.update(status="cancelled", error=reason)
            if not job.get("cancel_reason"):
                raise
        except Exception as exc:  # noqa: BLE001 -- 后台任务边界，禁止回传原始凭证或请求
            reason = describe_error(
                exc, timeout="试运行超时", fallback="试运行失败，请检查宿主日志"
            )
            job.update(status="failed", error=reason)
            logger.warning("文枢：试运行失败，类型=%s", type(exc).__name__)
        finally:
            self.pipeline.release(ctx.key)
            self.pipeline.tasks.discard(job.get("task"))
            await self.pipeline.record(run, status, ctx.cfg, test=True, reason=reason)
            if not self.pipeline.closed:
                self.expiry[job_id] = asyncio.get_running_loop().call_later(
                    JOB_TTL, self._expire, job_id
                )

    def _expire(self, job_id) -> None:
        self.jobs.pop(job_id, None)
        self.expiry.pop(job_id, None)

    def _own_job(self, job_id):
        job = self.jobs.get(job_id)
        if not job or job["owner"] != request.username:
            return None
        return job

    async def test_result(self):
        job = self._own_job(request.query.get("id", ""))
        if job is None:
            return error_response(
                "试运行不存在或结果已过期，请重新测试", status_code=404
            )
        hidden = ("owner", "task", "cancel_reason")
        return json_response({k: v for k, v in job.items() if k not in hidden})

    async def test_cancel(self):
        payload = await self._payload()
        job = self._own_job(str(payload.get("id", "")))
        if job is None:
            return error_response("试运行不存在或已结束", status_code=404)
        if job["status"] == "running" and job.get("task"):
            # 已发出的模型或搜索请求可能仍会计费，取消只停止后续步骤。
            job["cancel_reason"] = "已手动取消试运行"
            job["task"].cancel()
        return json_response({"status": job["status"]})

    def close(self) -> None:
        for handle in self.expiry.values():
            handle.cancel()
        self.expiry.clear()
        self.jobs.clear()
        # 仅清理仍属于本实例的路由，防止误删重载后新实例的注册。
        self.context.registered_web_apis[:] = [
            item
            for item in self.context.registered_web_apis
            if item[1] not in self.handlers
        ]
