"""
DukaanMitra AI Services - Hosted Groq Llama-3.3-70b Provider
Provides strict JSON schema tool calling with 15-second timeouts and bounded retries.
"""

import json
import os
import time
import urllib.error
import urllib.request
from typing import Any, Dict, List, Optional

from .base import BaseAIModel
from ..config import config


class GroqProviderError(RuntimeError):
    """Raised when the Groq API is unreachable or returns an invalid response."""


class GroqModel(BaseAIModel):
    """Hosted Groq Llama-3.3-70b-versatile inference provider."""

    DEFAULT_MODEL = "llama-3.3-70b-versatile"
    MAX_TIMEOUT_SECONDS = 15.0

    def __init__(
        self,
        api_key: Optional[str] = None,
        model_name: Optional[str] = None,
        base_url: Optional[str] = None,
        timeout_seconds: Optional[float] = None,
        max_retries: Optional[int] = None,
    ):
        resolved_key = (
            api_key
            if api_key is not None
            else os.getenv("GROQ_API_KEY", config.GROQ_API_KEY)
        ).strip()
        if not resolved_key:
            raise ValueError(
                "GROQ_API_KEY is required when using the Groq model provider. "
                "Set GROQ_API_KEY in the server environment."
            )

        self._api_key = resolved_key
        self.model_name = (
            model_name
            or os.getenv("GROQ_MODEL", config.GROQ_MODEL)
            or self.DEFAULT_MODEL
        ).strip()
        self.base_url = (
            base_url
            or os.getenv("GROQ_BASE_URL", config.GROQ_BASE_URL)
            or "https://api.groq.com/openai/v1"
        ).rstrip("/")

        raw_timeout = (
            timeout_seconds
            if timeout_seconds is not None
            else float(os.getenv("GROQ_TIMEOUT_SECONDS", str(config.GROQ_TIMEOUT_SECONDS)))
        )
        # Hard cap at 15s so slow upstreams never block FastAPI workers
        self.timeout_seconds = min(max(raw_timeout, 1.0), self.MAX_TIMEOUT_SECONDS)

        raw_retries = (
            max_retries
            if max_retries is not None
            else int(os.getenv("GROQ_MAX_RETRIES", str(config.GROQ_MAX_RETRIES)))
        )
        self.max_retries = max(0, min(raw_retries, 3))

    def _post_chat_completions(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        url = f"{self.base_url}/chat/completions"
        data = json.dumps(payload).encode("utf-8")
        headers = {
            "Authorization": f"Bearer {self._api_key}",
            "Content-Type": "application/json",
            "User-Agent": "dukaanmitra-copilot/1.0",
        }

        last_error: Optional[Exception] = None
        for attempt in range(self.max_retries + 1):
            req = urllib.request.Request(url, data=data, headers=headers, method="POST")
            try:
                with urllib.request.urlopen(req, timeout=self.timeout_seconds) as resp:
                    raw = resp.read().decode("utf-8")
                    return json.loads(raw)
            except urllib.error.HTTPError as err:
                last_error = err
                # Only retry on transient rate-limit or server errors
                if err.code in (429, 500, 502, 503, 504) and attempt < self.max_retries:
                    time.sleep(min(0.25 * (2 ** attempt), 1.0))
                    continue
                raise GroqProviderError(
                    f"Groq API returned HTTP {err.code}"
                ) from err
            except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError) as err:
                last_error = err
                if attempt < self.max_retries:
                    time.sleep(min(0.25 * (2 ** attempt), 1.0))
                    continue
                raise GroqProviderError(
                    f"Groq API request failed: {type(err).__name__}"
                ) from err

        raise GroqProviderError(f"Groq API request failed: {type(last_error).__name__}")

    def generate(self, prompt: str, system_instruction: str = "") -> str:
        messages: List[Dict[str, str]] = []
        if system_instruction:
            messages.append({"role": "system", "content": system_instruction})
        messages.append({"role": "user", "content": prompt})

        result = self._post_chat_completions(
            {
                "model": self.model_name,
                "messages": messages,
                "temperature": 0.1,
            }
        )
        choices = result.get("choices") or []
        if not choices:
            raise GroqProviderError("Groq API returned empty choices")
        return (choices[0].get("message", {}).get("content") or "").strip()

    def invoke_structured_tool(
        self,
        prompt: str,
        system_instruction: str,
        tool_name: str,
        tool_description: str,
        parameters_schema: Dict[str, Any],
    ) -> Dict[str, Any]:
        """Invokes Groq Llama-3.3-70b with strict JSON schema tool calling."""
        payload: Dict[str, Any] = {
            "model": self.model_name,
            "temperature": 0.0,
            "messages": [
                {"role": "system", "content": system_instruction},
                {"role": "user", "content": prompt},
            ],
            "tools": [
                {
                    "type": "function",
                    "function": {
                        "name": tool_name,
                        "description": tool_description,
                        "parameters": parameters_schema,
                    },
                }
            ],
            "tool_choice": {"type": "function", "function": {"name": tool_name}},
        }

        result = self._post_chat_completions(payload)
        choices = result.get("choices") or []
        if not choices:
            raise GroqProviderError("Groq API returned empty choices")

        message = choices[0].get("message") or {}
        tool_calls = message.get("tool_calls") or []
        if tool_calls:
            raw_args = tool_calls[0].get("function", {}).get("arguments", "{}")
            if isinstance(raw_args, dict):
                return raw_args
            try:
                parsed = json.loads(raw_args)
            except json.JSONDecodeError as err:
                raise GroqProviderError("Groq tool call returned invalid JSON") from err
            if not isinstance(parsed, dict):
                raise GroqProviderError("Groq tool call arguments must be a JSON object")
            return parsed

        # Fallback if model returned JSON content directly
        content = (message.get("content") or "").strip()
        if content:
            try:
                parsed = json.loads(content)
            except json.JSONDecodeError as err:
                raise GroqProviderError("Groq response content is not valid JSON") from err
            if isinstance(parsed, dict):
                return parsed

        raise GroqProviderError("Groq response did not contain a valid structured tool call")

    def generate_recommendation(
        self,
        agent: str,
        question: str,
        evidence: List[Dict[str, Any]],
        context: Dict[str, Any],
    ) -> Dict[str, Any]:
        sys_prompt = (
            f"You are the DukaanMitra '{agent}' retail intelligence copilot. "
            "Never execute financial writes directly; propose actions for human approval."
        )
        schema = {
            "type": "object",
            "properties": {
                "summary": {"type": "string"},
                "recommendation": {"type": "string"},
                "action_type": {"type": "string"},
                "structured_payload": {"type": "object"},
                "confidence_score": {"type": "number"},
            },
            "required": ["summary", "recommendation", "action_type"],
            "additionalProperties": False,
        }
        user_prompt = (
            f"Question: {question}\n"
            f"Evidence: {json.dumps(evidence, ensure_ascii=False)}\n"
            f"Context: {json.dumps(context, ensure_ascii=False)}"
        )
        parsed = self.invoke_structured_tool(
            prompt=user_prompt,
            system_instruction=sys_prompt,
            tool_name="emit_retail_recommendation",
            tool_description="Emit a structured DukaanMitra retail recommendation.",
            parameters_schema=schema,
        )
        return {
            "agent": agent,
            "summary": parsed.get("summary", ""),
            "recommendation": parsed.get("recommendation", ""),
            "action_type": parsed.get("action_type", "RECOMMENDATION_ONLY"),
            "structured_payload": parsed.get("structured_payload", {}),
            "evidence": evidence,
            "confidence_score": float(parsed.get("confidence_score", 0.9)),
        }
