"""
DukaanMitra AI Engineering Sandbox - Groq Cloud Model Provider
Routes agent recommendations through Groq's OpenAI-compatible Chat Completions API
using Llama-3.3-70b-versatile by default.
"""

import json
import os
import urllib.error
import urllib.request
from typing import Any

from ..config import config
from .base import BaseAIModel


class GroqModel(BaseAIModel):
    def __init__(
        self,
        api_key: str | None = None,
        base_url: str | None = None,
        model_name: str | None = None,
        timeout: int = 30,
    ):
        self.api_key = (
            api_key if api_key is not None else os.getenv("GROQ_API_KEY", config.GROQ_API_KEY)
        )
        self.base_url = (base_url or os.getenv("GROQ_BASE_URL", config.GROQ_BASE_URL)).rstrip("/")
        self.model_name = model_name or os.getenv("GROQ_MODEL", config.GROQ_MODEL)
        self.timeout = timeout

    def generate(self, prompt: str, system_instruction: str = "") -> str:
        url = f"{self.base_url}/chat/completions"
        messages: list[dict[str, str]] = []
        if system_instruction:
            messages.append({"role": "system", "content": system_instruction})
        messages.append({"role": "user", "content": prompt})

        payload = {
            "model": self.model_name,
            "messages": messages,
            "temperature": 0.2,
        }

        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
        }
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"

        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers=headers,
            method="POST",
        )

        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as response:
                raw_body = response.read().decode("utf-8")
                result = json.loads(raw_body)
                choices = result.get("choices", [])
                if choices and isinstance(choices[0], dict):
                    message = choices[0].get("message", {})
                    if isinstance(message, dict) and isinstance(message.get("content"), str):
                        return message["content"]
                return ""
        except Exception as exc:
            return f"[GROQ_FALLBACK] Error contacting Groq ({self.model_name}): {str(exc)}"

    def generate_recommendation(
        self,
        agent: str,
        question: str,
        evidence: list[dict[str, Any]],
        context: dict[str, Any],
    ) -> dict[str, Any]:
        sys_prompt = (
            f"You are the DukaanMitra '{agent}' retail intelligence agent in sandbox mode. "
            "Respond with a JSON object containing keys: summary, recommendation, action_type, "
            "structured_payload, confidence_score. Never execute financial transactions directly "
            "or exceed MAX_UNAPPROVED_SPENDING=0."
        )
        user_prompt = (
            f"Problem: {question}\nEvidence: {json.dumps(evidence)}\nContext: {json.dumps(context)}"
        )
        raw_text = self.generate(user_prompt, sys_prompt).strip()

        parsed: dict[str, Any] | None = None
        if raw_text.startswith("{"):
            try:
                candidate = json.loads(raw_text)
                if isinstance(candidate, dict):
                    parsed = candidate
            except json.JSONDecodeError:
                parsed = None

        if parsed:
            structured_payload = parsed.get("structured_payload", {})
            if not isinstance(structured_payload, dict):
                structured_payload = {"value": structured_payload}
            structured_payload.setdefault("model", self.model_name)
            structured_payload.setdefault("provider", "groq")

            confidence = parsed.get("confidence_score", 0.92)
            try:
                confidence_val = float(confidence)
            except (TypeError, ValueError):
                confidence_val = 0.92

            return {
                "agent": agent,
                "summary": str(
                    parsed.get("summary")
                    or f"Groq ({self.model_name}) analysis completed for {agent}."
                ),
                "recommendation": str(parsed.get("recommendation") or raw_text),
                "action_type": str(parsed.get("action_type") or "RECOMMENDATION_ONLY"),
                "structured_payload": structured_payload,
                "evidence": evidence,
                "confidence_score": max(0.0, min(1.0, confidence_val)),
            }

        return {
            "agent": agent,
            "summary": f"Groq ({self.model_name}) analysis completed for {agent}.",
            "recommendation": raw_text,
            "action_type": "RECOMMENDATION_ONLY",
            "structured_payload": {"model": self.model_name, "provider": "groq"},
            "evidence": evidence,
            "confidence_score": 0.92,
        }
