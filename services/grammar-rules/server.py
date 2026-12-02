#!/usr/bin/env python3
"""Renegade grammar rules service — a tiny HTTP sidecar around rules.py.

Optional component of the grammar stack (see
docs/editorial/GRAMMAR_ENGINE.md). The product talks to it over
localhost HTTP; when it is not running, grammar checks degrade to the
LanguageTool sidecar alone or to the bundled Harper floor. Nothing in
the core requires this service.

Endpoints:
  GET  /health  -> {"ok": true, "engine": "renegade-grammar-rules"}
  POST /check   <- {"text": "..."}
                -> {"findings": [{rule, category, message,
                                   span: {start, end}, spanText,
                                   suggestions: [...]}, ...]}

Bind/port via GRAMMAR_RULES_HOST / GRAMMAR_RULES_PORT
(default 127.0.0.1:8077). Standard library only — the single
third-party dependency is spaCy (+ its en_core_web_sm model).
"""
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from rules import check_text

MAX_TEXT_CHARS = 200_000


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def _send_json(self, status, payload):
        body = json.dumps(payload).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == '/health':
            self._send_json(200, {'ok': True, 'engine': 'renegade-grammar-rules'})
        else:
            self._send_json(404, {'error': 'not found'})

    def do_POST(self):
        if self.path != '/check':
            self._send_json(404, {'error': 'not found'})
            return
        try:
            length = int(self.headers.get('Content-Length') or 0)
            raw = self.rfile.read(length) if length else b'{}'
            data = json.loads(raw.decode('utf-8'))
            text = data.get('text')
            if not isinstance(text, str):
                raise ValueError('body must be JSON with a string "text" field')
            if len(text) > MAX_TEXT_CHARS:
                raise ValueError(f'text exceeds {MAX_TEXT_CHARS} characters')
            self._send_json(200, {'findings': check_text(text)})
        except Exception as exc:  # a bad request must not kill the service
            self._send_json(400, {'error': str(exc)})

    def log_message(self, fmt, *args):
        import sys

        sys.stderr.write('grammar-rules: ' + fmt % args + '\n')


def main():
    host = os.environ.get('GRAMMAR_RULES_HOST', '127.0.0.1')
    port = int(os.environ.get('GRAMMAR_RULES_PORT', '8077'))
    server = ThreadingHTTPServer((host, port), Handler)
    print(f'grammar-rules listening on {host}:{port}', flush=True)
    server.serve_forever()


if __name__ == '__main__':
    main()
