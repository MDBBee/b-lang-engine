#!/usr/bin/env python3
"""Refresh the runtime corpus the app reads.

corpus1 is the single source of truth. This copies corpus1/text/ and
corpus1/index.md into corpus2/corpus2/, which the engine reads at runtime.
Never hand-edit corpus2.

    uv run sync_corpus2.py
"""
import os
import shutil

BUILDER = os.path.dirname(os.path.abspath(__file__))
SOURCE = os.path.abspath(os.path.join(BUILDER, '..', 'corpus1'))
TARGET = os.path.abspath(os.path.join(BUILDER, '..', 'corpus2', 'corpus2'))

NOTICE = 'Generated from corpus1 by kb-builder/sync_corpus2.py — do not edit.\n'


def main():
    if os.path.isdir(TARGET):
        shutil.rmtree(TARGET)
    shutil.copytree(os.path.join(SOURCE, 'text'), TARGET)
    shutil.copy(os.path.join(SOURCE, 'index.md'), os.path.join(TARGET, 'index.md'))
    readme = os.path.join(os.path.dirname(TARGET), 'README.md')
    with open(readme, 'w', encoding='utf-8', newline='\n') as handle:
        handle.write(NOTICE)
    files = sum(len(names) for _, _, names in os.walk(TARGET))
    print(f'synced {files} files to {TARGET}')


main()
