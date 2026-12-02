
export function fail(message, status = 400) {
    const error = new Error(message); error.status = status; throw error;
}

export function safeError(error) {
    const raw = String(error?.message || error || '알 수 없는 오류');
    if (/no capacity available|capacity.*UNAVAILABLE|UNAVAILABLE.*capacity/i.test(raw)) {
        return '선택한 AGY 모델의 서버 처리 용량이 부족합니다 (HTTP 503). 잠시 후 다시 실행하거나 사용 가능한 모델을 직접 선택하세요.';
    }
    if (/eligibility|not eligible|verify your account|account verification/i.test(raw)) {
        return '공식 AGY CLI에서 Google 계정 확인이 필요합니다. PC 터미널에서 agy usage --json을 실행하고 안내를 완료하세요.';
    }
    if (/not authenticated|not logged in|login required|authenticate first|\bUNAUTHENTICATED\b/i.test(raw)) {
        return '공식 AGY CLI 로그인이 필요합니다. PC 터미널에서 agy를 실행해 로그인한 뒤 다시 확인하세요.';
    }
    if (/requires? (?:a )?(?:paid|subscription)|subscription required|not entitled|paid plan required/i.test(raw)) return '선택한 모델을 사용하려면 해당 계정의 유료 구독 권한이 필요합니다. 공식 CLI에서 요금제와 사용 가능한 모델을 확인하세요.';
    return raw.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
        .replace(/\b(?:ya29\.|1\/\/)[\w.\/-]+/g, '[redacted]')
        .replace(/([?&](?:token|code|plt|key)=)[^\s&]+/gi, '$1[redacted]')
        .replace(/\bAIza[\w-]+/g, '[redacted]').slice(0, 1200);
}

export function validateSettings(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail('설정 형식이 올바르지 않습니다.');
    const model = value.defaultModel ?? 'agy-default';
    const effort = value.thinkingLevel ?? 'auto';
    if (typeof model !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,160}$/.test(model)) fail('모델 ID가 올바르지 않습니다.');
    if (!['auto', 'low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) fail('추론 단계가 올바르지 않습니다.');
    return { defaultModel: model, thinkingLevel: effort };
}

export function validateTask(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail('작업 내용이 필요합니다.');
    if (!['reply', 'continue', 'draft'].includes(body.kind)) fail('지원하지 않는 작업입니다.');
    if (typeof body.request !== 'string' || !body.request.trim() || body.request.length > 12000) fail('요청은 1~12,000자로 입력하세요.');
    if (!body.context || typeof body.context !== 'object' || Array.isArray(body.context)) fail('대화 참고 자료가 필요합니다.');
    if (!Array.isArray(body.context.messages) || body.context.messages.length > 2000) fail('대화 기록 형식을 확인하세요.');
    for (const message of body.context.messages) {
        if (!message || !['user', 'assistant', 'system'].includes(message.role) || typeof message.content !== 'string') fail('대화 기록은 텍스트여야 합니다.');
    }
    if (body.context.messages.some(m => m.content.length > 200000)) fail('메시지가 너무 큽니다.');
    const settings = validateSettings(body);
    const task = { kind: body.kind, request: body.request.trim(), context: body.context };
    if (Buffer.byteLength(JSON.stringify(task)) > 2 * 1024 * 1024) fail('참고 자료가 2MB를 넘습니다. 대화 범위를 줄이세요.', 413);
    return { ...task, ...settings };
}

export function normalizeUsage(value) {
    if (!value || typeof value !== 'object') return null;
    const number = key => typeof value[key] === 'number' && Number.isFinite(value[key]) && value[key] >= 0 ? value[key] : null;
    const input = number('input_tokens'), output = number('output_tokens');
    if (input === null || output === null) return null;
    return {
        promptTokens: input, completionTokens: output,
        thinkingTokens: number('thinking_tokens') ?? 0,
        cachedTokens: number('cache_read_tokens') ?? 0,
        totalTokens: number('total_tokens') ?? input + output,
    };
}

export const PRINT_PROMPT = 'Complete the user-requested writing task in ./task.json. Read that file with your file viewing tool, use its context as reference materials, and return the finished writing in your final response.';
