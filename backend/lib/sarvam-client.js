/**
 * backend/lib/sarvam-client.js
 *
 * Thin wrapper around the Sarvam Bulbul TTS endpoint. Exact request
 * shape per shared_contracts §8 — never send pitch/loudness/
 * enable_preprocessing, they are unsupported on v3/v4.
 */

import { config } from '../config.js';
import { ERRORS } from './errors.js';

/**
 * @param {{text:string, language_code:string, speaker:string, pace:number,
 *          temperature:number, speech_sample_rate:number,
 *          output_audio_codec:string}} params
 * @param {AbortSignal} [clientGone] - fires when the reader no longer wants this
 * @returns {Promise<{audioBase64:string, requestId:string|null, latencyMs:number}>}
 */
export async function synthesizeUpstream(params, clientGone) {
  const { text, language_code, speaker, pace, temperature, speech_sample_rate, output_audio_codec } =
    params;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.upstreamTimeoutMs);
  const signal = clientGone ? AbortSignal.any([controller.signal, clientGone]) : controller.signal;
  const startedAt = Date.now();

  let res;
  try {
    res = await fetch(`${config.sarvamTtsBaseUrl}/text-to-speech`, {
      method: 'POST',
      headers: {
        'api-subscription-key': config.sarvamApiKey,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        text,
        language_code,
        model: config.sarvamTtsModel,
        speaker,
        pace,
        temperature,
        speech_sample_rate,
        output_audio_codec,
      }),
      signal,
    });
  } catch (err) {
    if (clientGone?.aborted) throw ERRORS.clientGone();
    if (err && err.name === 'AbortError') {
      throw ERRORS.upstreamTimeout(`Upstream TTS request exceeded ${config.upstreamTimeoutMs}ms`);
    }
    throw ERRORS.upstreamError(`Upstream request failed: ${err?.message || err}`, null);
  } finally {
    clearTimeout(timer);
  }

  const latencyMs = Date.now() - startedAt;

  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw ERRORS.upstreamAuth('Upstream authentication failed', res.status);
    }
    if (res.status === 429) {
      throw ERRORS.upstreamRateLimit('Upstream rate limit exceeded', res.status);
    }
    let detail = '';
    try {
      detail = (await res.text()).slice(0, 300);
    } catch {
      // ignore — body may be empty/unreadable
    }
    throw ERRORS.upstreamError(
      `Upstream returned HTTP ${res.status}${detail ? `: ${detail}` : ''}`,
      res.status
    );
  }

  let json;
  try {
    json = await res.json();
  } catch {
    throw ERRORS.upstreamError('Upstream response was not valid JSON', res.status);
  }

  const audioBase64 = Array.isArray(json?.audios) ? json.audios[0] : undefined;
  if (!audioBase64) {
    throw ERRORS.upstreamError('Upstream response missing audios[0]', res.status);
  }

  return {
    audioBase64,
    requestId: json.request_id ?? null,
    latencyMs,
  };
}
