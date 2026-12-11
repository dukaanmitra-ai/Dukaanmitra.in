"""
DukaanMitra AI Engineering Sandbox - Abstract AI Provider Interface
"""

from abc import ABC, abstractmethod
from typing import Any

class BaseAIModel(ABC):
    @abstractmethod
    def generate(self, prompt: str, system_instruction: str = "") -> str:
        """Generates plain text response from the underlying model."""
        pass

    @abstractmethod
    def generate_recommendation(
        self,
        agent: str,
        question: str,
        evidence: list[dict[str, Any]],
        context: dict[str, Any]
    ) -> dict[str, Any]:
        """Generates structured recommendation adhering to DukaanMitra schema."""
        pass
