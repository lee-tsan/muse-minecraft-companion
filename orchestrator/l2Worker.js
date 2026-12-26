// Works on mailbox jobs inside this process, for L2_MODE=local_think and openai_compat.
// It goes through the same claim and result steps as Muse, so switching the mode changes nothing else.

const PLAN_SCHEMA = {
  type: 'object', required: ['schema_version', 'request_id', 'expires_at', 'goal', 'say_before', 'steps', 'report_ok', 'report_partial', 'report_fail'],
  properties: {
    schema_version: { enum: ['1.0'] }, request_id: { type: 'string' }, expires_at: { type: 'integer' }, goal: { type: 'string' }, ask_first: { type: 'boolean' }, ask_first_reason: { type: ['string', 'null'] },
    say_before: { type: 'string' }, report_ok: { type: 'string' }, report_partial: { type: 'string' }, report_fail: { type: 'string' }, risks: { type: 'array', items: { type: 'string' } },
    steps: {
      type: 'array', minItems: 1, maxItems: 20,
      items: {
        type: 'object', required: ['id', 'cmd', 'args'],
        properties: {
          id: { type: 'string' }, depends_on: { type: 'array', items: { type: 'string' } }, cmd: { type: 'string' }, args: { type: 'object' },
          preconditions: { type: 'array', items: { type: 'object' } }, verify: { type: ['object', 'null'] }, timeout_sec: { type: 'integer' }, max_retries: { type: 'integer' }, on_fail: { type: 'object' },
        },
      },
    },
  },
}
const SCHEMAS = {
  talk: { type: 'object', required: ['reply', 'plan'], properties: { reply: { type: ['string', 'null'] }, plan: { anyOf: [PLAN_SCHEMA, { type: 'null' }] } } },
  plan_action: PLAN_SCHEMA,
  secretary_qa: { type: 'object', required: ['answer'], properties: { answer: { type: 'string' } } },
  memory_compact: {
    type: 'object', required: ['base_version', 'removeIds', 'upsertEntries'],
    properties: {
      base_version: { type: 'integer' }, removeIds: { type: 'array', items: { type: 'string' } },
      upsertEntries: { type: 'array', items: { type: 'object', required: ['text'], properties: { id: { type: ['string', 'null'] }, key: { type: ['string', 'null'] }, text: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } } } } },
    },
  },
}

/** jobTypes: what this model may do. A small local model must not touch the long-term memory. */
export function startWorker({ mailbox, llm, jobTypes, trace = () => {} }) {
  let busy = false, stopped = false
  const work = async () => {
    if (busy || stopped) return
    busy = true
    try {
      for (let claim; !stopped && (claim = mailbox.claim({ jobTypes }));) {
        const { job, lease_id, request_id } = claim
        const { instructions, ...data } = job
        let user = JSON.stringify(data)
        for (let attempt = 0; attempt < 2; attempt++) {
          let result
          try {
            result = (await llm.chatJson({ system: instructions, user, schema: SCHEMAS[job.job_type], maxTokens: 2500, temperature: 0.2 })).data
          } catch (e) {
            trace('l2_worker_error', { request_id, error: e.message })
            break
          }
          const r = mailbox.submit(request_id, { request_id, lease_id, result })
          if (r.status !== 422 || !r.body.err.retryable) break
          user = `${JSON.stringify(data)}\n\n你上次的答案被退回：\n${r.body.err.errors.join('\n')}\n上次的答案：${JSON.stringify(result)}\n請修正後重新輸出完整 JSON。`
        }
      }
    } finally {
      busy = false
    }
  }
  mailbox.on('posted', () => setImmediate(work))
  mailbox.local = true
  return { stop: () => { stopped = true } }
}
