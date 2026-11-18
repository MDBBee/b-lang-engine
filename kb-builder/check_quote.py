#!/usr/bin/env python3
"""Validate a generated question's citation.
Usage: check_quote.py <path under text/> "<verbatim quote>"
Checks: file exists, status/use ok, quote occurs in the body (whitespace/hyphen-linebreak tolerant).
On success prints the metadata the app should attach (title, section, url, version_date)."""
import sys, re, os
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'text'))
def norm(s):
    s = re.sub(r'-\s*\n\s*', '', s)            # soft hyphen line breaks
    s = re.sub(r'\s+', ' ', s).lower()
    return s.replace('\u00ad', '')
def check(path, quote):
    f = os.path.join(ROOT, path)
    if not os.path.isfile(f): return False, 'file not found'
    raw = open(f, encoding='utf-8').read(); _, head, body = raw.split('---\n', 2)
    meta = dict(l.split(': ', 1) for l in head.strip().split('\n') if ': ' in l)
    if meta.get('use_for_questions') not in ('yes',): return False, f"file not usable for questions ({meta.get('use_for_questions')})"
    if meta.get('status') not in ('in_force', 'supporting_not_law'): return False, f"bad status {meta.get('status')}"
    if norm(quote) not in norm(body): return False, 'quote not found in file'
    return True, {k: meta.get(k) for k in ('source', 'source_id', 'source_type', 'section', 'title', 'version_date', 'effective_from', 'url', 'status')}
if __name__ == '__main__':
    ok, res = check(sys.argv[1], sys.argv[2]); print('OK' if ok else 'FAIL', res); sys.exit(0 if ok else 1)
