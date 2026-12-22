#!/usr/bin/env bash
# Tries NVIDIA FLUX.2 [klein] with different request bodies and prints only the outcome.
URL=https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux.2-klein-4b
try() {
  code=$(curl -s -o /tmp/r.json -w '%{http_code}' -X POST "$URL" -H "Authorization: Bearer $NVIDIA_API_KEY" -H 'Accept: application/json' -H 'Content-Type: application/json' -d "$1")
  echo "$1 -> HTTP $code $(python3 -c "import json;d=json.load(open('/tmp/r.json'));a=(d.get('artifacts') or [{}])[0];print(a.get('finishReason'), len(a.get('base64') or ''), {k:v for k,v in d.items() if k!='artifacts'})" 2>&1 | head -c 400)"
}
try '{"prompt":"a cat"}'
try '{"prompt":"a cat","width":1024,"height":1024}'
try '{"prompt":"a cat","width":1024,"height":1024,"steps":4}'
try '{"prompt":"a cute cartoon elephant in a jungle","width":1024,"height":1024,"steps":4}'
try '{"prompt":"a cat","width":1024,"height":1024,"steps":4,"image":[]}'
try '{"prompt":"a cat","width":1248,"height":832,"steps":4}'
try '{"prompt":"a cat","width":1024,"height":1024,"steps":20}'
curl -s -X POST "$URL" -H "Authorization: Bearer $NVIDIA_API_KEY" -H 'Accept: application/json' -H 'Content-Type: application/json' -d '{"prompt":"a cat","width":1024,"height":1024,"steps":4}' -D /tmp/h.txt -o /dev/null; grep -iv "authorization\|set-cookie" /tmp/h.txt
