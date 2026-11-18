import os, re
from bs4 import BeautifulSoup

# Official source documents live with the corpus they were built from.
UP = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'corpus1', 'originals') + os.sep
def load(fn):
    s=BeautifulSoup(open(UP+fn,encoding='utf-8',errors='ignore').read(),'lxml')
    for x in s(['script','style']): x.decompose()
    return s
def sections(s):
    out=[]
    for h in s.find_all(re.compile('^h[1-6]$')):
        hid=h.get('id') or ''
        if not re.search(r'(^|__)sec_',hid): continue
        sec=h.parent
        if sec.name!='section': continue
        m=re.search(r'chp_([0-9a-z]+)__sec',hid)
        mm=re.search(r'sec_(.+)$',hid); n=mm.group(1) if mm else hid
        out.append(dict(id=hid,sec=sec,chp=m.group(1) if m else None,num=n))
    return out

from bs4 import NavigableString
BLOCK=['p','li','div','h1','h2','h3','h4','h5','h6','section','table','tr','ul','ol','br','dd','dt']
def sec_text(sec):
    import copy
    c=copy.copy(sec)
    for t in c.find_all(BLOCK):
        t.insert_before(NavigableString('\n')); t.insert_after(NavigableString('\n'))
    raw=c.get_text('')
    lines=[re.sub(r'[ \t\u00a0]+',' ',l).strip() for l in raw.split('\n')]
    lines=[l for l in lines if l]
    txt='\n'.join(lines)
    txt=re.sub(r'\s+([,.;:)])',r'\1',txt); txt=re.sub(r'\(\s+','(',txt)
    return txt
def is_english(txt):
    fi=len(re.findall(r'\b(ja|tai|sekä|ei|on|joka|että|jos)\b',txt)); en=len(re.findall(r'\b(and|or|the|shall|is|of|to)\b',txt))
    return en>fi

# ---------------------------------------------------------------- tidy-up
LIST_MARKER = re.compile(r'^(\d+\)|[a-zäöå]\)|\d+\.)$')
CITATION = re.compile(r'^\([\d./]+\)$')
# Words that follow a real compound hyphen ("vuorovaikutus- ja kielitaito"),
# where the hyphen must be kept rather than treated as a line break.
CONJUNCTIONS = {'ja', 'tai', 'sekä', 'eli', 'että', 'taikka'}

def dehyphenate(txt):
    """Undo PDF line-break hyphenation: 'vähin-\ntään' -> 'vähintään'."""
    out = []
    for line in txt.split('\n'):
        if out and out[-1].endswith('-') and line[:1].islower() and line.split()[0] not in CONJUNCTIONS:
            out[-1] = out[-1][:-1] + line
        else:
            out.append(line)
    return '\n'.join(out)

def tidy(txt):
    """Join orphaned list markers and amendment citations onto their text line."""
    out = []
    for line in txt.split('\n'):
        line = line.strip()
        if not line:
            out.append('')
        elif out and out[-1] and LIST_MARKER.match(out[-1]):
            out[-1] = out[-1] + ' ' + line
        elif out and out[-1] and CITATION.match(line):
            out[-1] = out[-1] + ' ' + line
        else:
            out.append(line)
    return '\n'.join(out)

# ---------------------------------------------------------------- momentit
# A Finlex authorial note describes the momentti (subsection) just above it.
# "muutettu 1 momentti tulee voimaan 1.2.2027" -> that block is future wording.
# "2 momentti on ... voimassa 1.9.2026-31.8.2034" -> that block is in force now.
# "Aiempi sanamuoto kuuluu:" -> the block just below holds the other wording.
NOTE_RANGE = re.compile(r'(\d+)\s*momentti on .*?voimassa (\d{1,2}\.\d{1,2}\.\d{4})\s*[–-]\s*(\d{1,2}\.\d{1,2}\.\d{4})')
NOTE_FUTURE = re.compile(r'(\d+)\s*momentti(?:\s+on)?.*?tulee voimaan (\d{1,2}\.\d{1,2}\.\d{4})')
ALTERNATE = 'Aiempi sanamuoto kuuluu'

def iso(fi_date):
    """'1.2.2027' -> '2027-02-01'."""
    d, m, y = fi_date.split('.')
    return f'{y}-{int(m):02d}-{int(d):02d}'

def _apply_note(block, note, today):
    found = NOTE_RANGE.search(note)
    if found:
        block['momentti'] = int(found.group(1))
        block['effective_from'] = iso(found.group(2))
        block['until'] = iso(found.group(3))
        block['status'] = 'in_force' if block['effective_from'] <= today <= block['until'] else 'superseded'
        return
    found = NOTE_FUTURE.search(note)
    if found:
        block['momentti'] = int(found.group(1))
        block['effective_from'] = iso(found.group(2))
        block['status'] = 'in_force' if block['effective_from'] <= today else 'not_yet_in_force'

def momentit(sec, today):
    """Split a section into momentti blocks tagged with their force status.

    Returns (heading_text, blocks). Each block is a dict with text, status
    ('in_force' | 'not_yet_in_force' | 'superseded'), effective_from and until.
    """
    heading = ''
    blocks = []
    alternate_for = None
    for child in sec.find_all(recursive=False):
        cls = ' '.join(child.get('class') or [])
        if re.match(r'^h[1-6]$', child.name):
            heading = sec_text(child)
            continue
        if 'noteAuthorial' in cls:
            if blocks:
                _apply_note(blocks[-1], re.sub(r'\s+', ' ', child.get_text(' ')).strip(), today)
                alternate_for = len(blocks) - 1 if ALTERNATE in child.get_text(' ') else None
            continue
        text = sec_text(child)
        if not text:
            continue
        if 'subsection' in cls or not blocks:
            block = dict(text=text, status='in_force', effective_from=None, until=None, momentti=None)
            if alternate_for is not None:
                prior = blocks[alternate_for]
                block['momentti'] = prior['momentti']
                if prior['status'] == 'in_force':
                    block['status'] = 'superseded'          # prior is the current wording
                else:
                    block['until'] = prior['effective_from']  # in force until the amendment lands
                alternate_for = None
            blocks.append(block)
        else:
            blocks[-1]['text'] += '\n' + text
    return heading, blocks
