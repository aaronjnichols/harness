## Status
blocked

## Last Commit
see `git log -1`. Implementation 756004e, review fixes 8cc6234, eval kit and docs 23c88d9.

## Active Task
task-016: Eval: gpt-6.1-sol (high) writes a due diligence report (blocked on credentials)

## Context Not in Git
- Paper = "Freehand: The Bitter Lesson Comes to Agent Harnesses" (Microsoft, arXiv 2612.02442). Reference code
  microsoft/FreeHand (MIT, Python) was read for the Sign in with ChatGPT flow; it is not vendored.
- The ChatGPT subscription uses OpenAI's official open-source token-sharing flow (client_id=dynamic_agent_client,
  then an issued client id; Bearer token on api.openai.com/v1/responses; store:false, stream:true). It is NOT the
  Codex CLI client id or chatgpt.com/backend-api; the original plan for task-009 said that and was corrected.
- Claude consumer subscriptions are not permitted in third-party harnesses, so Anthropic is API key only.
- gpt-6.1-sol is not in OpenCode Go's model list (Zen only), so the eval must use ChatGPT or an OpenAI key.
- OpenCode Go: base https://opencode.ai/inference/go; /openai/v1 (chat + responses) and /anthropic; wants an
  x-opencode-session header and its own User-Agent. Prices come from the public /v1/models endpoint.
- Anthropic Opus 5.5 preserved thinking: transcript edits invalidate later thinking blocks, so requests send
  thinking.block_binding.prefix_mismatch_behavior=drop_block with beta thinking-binding-controls-2026-08-01.
- The cloud env "harness" (personal) allows arxiv.org, the openai/anthropic/opencode hosts and chatgpt.com. There are
  no keys in it. The request_credential tool was not offered in this session.
- task-009 is in "review": a live ChatGPT browser sign-in has never been exercised (no browser or localhost in the
  cloud). Do one manual check locally.

## Next Action
On a machine with a browser: `npm install -g .` (or run ./bin/nothing.js), `nothing login chatgpt`, then
`PROVIDER=chatgpt MODEL=gpt-6.1-sol EFFORT=high eval/dd-report/run.sh`. Read runs/<id>/work/report.md against
runs/<id>/answer_key.json, then fill the Results section of eval/dd-report/EVALUATION.md (task-017).
