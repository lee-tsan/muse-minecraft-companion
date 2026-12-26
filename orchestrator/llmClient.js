// The only place that calls a language model. Switching vendors means changing three lines in .env.

export class LlmError extends Error {}

/** Parses a model's answer, also when it is wrapped in thoughts or a code fence. */
export function parseJson(text) {
  const t = String(text).replace(/<think>[\s\S]*?<\/think>/g, '').trim()
  for (const candidate of [t, t.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1], t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)]) {
    try {
      const v = JSON.parse(candidate)
      if (v && typeof v === 'object') return v
    } catch {
      // try the next form
    }
  }
  throw new LlmError(`not JSON: ${t.slice(0, 120)}`)
}

export class LlmClient {
  /** cfg: { provider: 'ollama'|'openai_compat', baseUrl, model, apiKey, numCtx, keepAlive, think, timeoutMs } */
  constructor(cfg) {
    this.cfg = cfg
  }

  /** Returns { data, ms, tokensIn, tokensOut }. Throws LlmError when the model is away, slow or talks nonsense. */
  async chatJson({ system, user, schema, maxTokens = 250, temperature = 0.1, timeoutMs = this.cfg.timeoutMs }) {
    const { provider, baseUrl, model, apiKey, numCtx, keepAlive, think } = this.cfg
    const messages = [{ role: 'system', content: system }, { role: 'user', content: user }]
    const ollama = provider === 'ollama'
    const body = ollama
      ? { model, messages, stream: false, think, format: schema, keep_alive: keepAlive, options: { num_ctx: numCtx, temperature, num_predict: think ? maxTokens * 4 : maxTokens } }
      : { model, messages, temperature, max_tokens: maxTokens, response_format: { type: 'json_schema', json_schema: { name: 'answer', schema } } }
    const started = performance.now()
    const r = await this.#post(`${baseUrl.replace(/\/$/, '')}${ollama ? '/api/chat' : '/chat/completions'}`, body, apiKey, timeoutMs)
    const text = ollama ? r.message?.content : r.choices?.[0]?.message?.content
    return {
      data: parseJson(text ?? ''), ms: Math.round(performance.now() - started),
      tokensIn: r.prompt_eval_count ?? r.usage?.prompt_tokens, tokensOut: r.eval_count ?? r.usage?.completion_tokens,
    }
  }

  async #post(url, body, apiKey, timeoutMs) {
    let res, json
    try {
      res = await fetch(url, {
        method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
        headers: { 'Content-Type': 'application/json', ...(apiKey && { Authorization: `Bearer ${apiKey}` }) },
      })
      json = await res.json()
    } catch (e) {
      throw new LlmError(e.name === 'TimeoutError' ? `no answer within ${timeoutMs} ms` : `cannot reach the model: ${e.cause?.code ?? e.message}`)
    }
    if (!res.ok || json.error) throw new LlmError(`model error ${res.status}: ${JSON.stringify(json.error ?? '').slice(0, 200)}`)
    return json
  }

  /** Loads the model and the fixed part of the prompt, so that the first player does not wait for it (a cold load took 42 s). */
  async warmUp(system, schema) {
    const slow = new LlmClient({ ...this.cfg, timeoutMs: 180000 })
    return slow.chatJson({ system, user: '你好', schema, maxTokens: 30 }).catch(e => {
      if (/not JSON/.test(e.message)) return null // cut off on purpose
      throw e
    })
  }
}
