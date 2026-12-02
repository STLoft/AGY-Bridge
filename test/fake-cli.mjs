import fs from 'node:fs/promises';
const args = process.argv.slice(2);
const emit = value => process.stdout.write(JSON.stringify(value) + '\n');
if (args.includes('--version')) { console.log('1.5.22-test'); process.exit(0); }
if (args[0] === 'models') { console.log('Fetching available models...\ngemini-test-high\tTest model (High)'); process.exit(0); }
if (args[0] === 'usage') { console.log(JSON.stringify({ status: 'SUCCESS', command: { data: { groups: [] } } })); process.exit(0); }
const task = JSON.parse(await fs.readFile('task.json', 'utf8'));
if (task.kind === 'image') {
    for (const name of task.context.image_task.references) await fs.access(name);
    if (task.context.image_task.prompt !== 'no-image') await fs.writeFile('generated.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWZkAAAAASUVORK5CYII=', 'base64'));
    emit({ event: 'result', result: { status: 'SUCCESS', response: 'image done', conversation_id: '00000000-0000-4000-8000-000000000001', usage: { input_tokens: 10, output_tokens: 3 } } });
    process.exit(0);
}
if (task.request === 'capacity') {
    await fs.writeFile('cli.log', 'HTTP 503: No capacity available for model fixture');
    emit({ event: 'step_update', step_update: { step_type: 'error_message' } });
    setInterval(() => {}, 1000);
}
else if (task.request === 'hang') { emit({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'partial' } }); setInterval(() => {}, 1000); }
else if (task.request === 'no-result') { console.log('ordinary diagnostic'); }
else {
    const response = '한글 완성 답변';
    const line = JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: response } }) + '\n';
    const bytes = Buffer.from(line); process.stdout.write(bytes.subarray(0, bytes.indexOf(Buffer.from('글')) + 1));
    process.stdout.write(bytes.subarray(bytes.indexOf(Buffer.from('글')) + 1));
    emit({ event: 'step_update', step_update: { step_type: 'tool', tool_info: { output: 'must not be displayed' } } });
    emit({ event: 'result', result: { status: task.request === 'failed' ? 'ERROR' : 'SUCCESS', error: 'fixture error', response, conversation_id: 'fixture-conversation', usage: { input_tokens: 32, output_tokens: 7, thinking_tokens: 2, total_tokens: 41 } } });
    if (task.request === 'exit-failure') process.exitCode = 1;
    if (task.request === 'environment') {
        if (process.env.AG_REFRESH_TOKEN || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY) throw new Error('Billing credentials leaked into child');
    }
}
