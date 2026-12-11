import axios from 'axios';
import { SttProvider } from '../agents/voice.agent';
import { OcrProvider } from '../agents/ocr.agent';

export class HttpSttProvider implements SttProvider {
  private baseUrl: string;
  private timeoutMs: number;

  constructor(
    baseUrl: string = process.env.AI_SERVICES_URL || 'http://localhost:8000',
    timeoutMs: number = 30000
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
  }

  async transcribe(audioUrl: string, languageHint: string = 'hi'): Promise<{
    transcript: string;
    language: string;
    confidence: number;
  }> {
    if (!audioUrl) {
      throw new Error('HttpSttProvider: audioUrl is required for transcription');
    }

    const res = await axios.post(
      `${this.baseUrl}/api/v1/voice/transcribe`,
      {
        media_url: audioUrl,
        language: languageHint,
      },
      { timeout: this.timeoutMs }
    );

    const data = res.data || {};
    const transcript = (data.transcript ?? data.text ?? '').trim();
    if (!transcript) {
      throw new Error('HttpSttProvider: transcription returned empty text');
    }

    return {
      transcript,
      language: data.language || languageHint,
      confidence: typeof data.confidence === 'number' ? data.confidence : 0.85,
    };
  }
}

export class HttpOcrProvider implements OcrProvider {
  private baseUrl: string;
  private timeoutMs: number;

  constructor(
    baseUrl: string = process.env.AI_SERVICES_URL || 'http://localhost:8000',
    timeoutMs: number = 30000
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
  }

  async recognize(imageUrl: string): Promise<{ text: string; confidence: number }> {
    if (!imageUrl) {
      throw new Error('HttpOcrProvider: imageUrl is required for OCR');
    }

    const res = await axios.post(
      `${this.baseUrl}/api/v1/ocr/parse-bill`,
      {
        image_url: imageUrl,
      },
      { timeout: this.timeoutMs }
    );

    const data = res.data || {};
    const text = (data.text ?? data.ocr_text ?? '').trim();
    if (!text) {
      throw new Error('HttpOcrProvider: OCR returned empty text');
    }

    return {
      text,
      confidence: typeof data.confidence === 'number' ? data.confidence : 0.8,
    };
  }
}
