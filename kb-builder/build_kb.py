#!/usr/bin/env python3
"""Build the taxi-exam knowledge base: one file per section, with a metadata header.
Finnish text is copied exactly (whitespace-normalised only). Re-run when sources change."""
import re, os, json, hashlib, shutil, subprocess, datetime, sys
sys.path.insert(0, os.path.dirname(__file__))
from lib import load, sections, sec_text, is_english, tidy, dehyphenate, momentit

BUILDER = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(BUILDER, '..', 'corpus1'))
UP = f'{ROOT}/originals/'
TEXT = f'{ROOT}/text'; ORIG = f'{ROOT}/originals'
RETRIEVED = '2026-11-03'
# A rebuild is a full rebuild: drop sections that are no longer picked.
if os.path.isdir(TEXT): shutil.rmtree(TEXT)
index = []     # rows for index.md
manifest = []

def hdr(d):
    return '---\n' + '\n'.join(f'{k}: {v}' for k, v in d.items()) + '\n---\n\n'

def write(folder, name, meta, body, title, areas, use):
    os.makedirs(f'{TEXT}/{folder}', exist_ok=True)
    path = f'{folder}/{name}.md'
    meta = dict(meta); meta['areas'] = areas or 'none'; meta['use_for_questions'] = use
    body = dehyphenate(body)
    open(f'{TEXT}/{path}', 'w', encoding='utf-8', newline='\n').write(hdr(meta) + body.strip() + '\n')
    index.append((path, title, meta['source_type'], meta['status'], areas or '-', use))

# ---------------------------------------------------------------- ACTS (HTML)
ACTS = {
 'laki_320-2017': dict(fn='laki_320-2017.html', name='Laki liikenteen palveluista', id='320/2017', url='https://www.finlex.fi/fi/lainsaadanto/2017/320',
   pick={'15a':'3,4','17':'4,5','25':'4','25a':'4','26':'4','26a':'2','26b':'4','150a':'2','151':'3,4','152':'3','245':'4','246':'4','246a':'4','268a':'3,4'}),
 'tieliikennelaki_729-2018': dict(fn='tieliikennelaki_729-2018.html', name='Tieliikennelaki', id='729/2018', url='https://www.finlex.fi/fi/lainsaadanto/2018/729',
   pick={'3':'5','4':'5','5':'5','6':'5','7':'1,4,5','8':'5','9':'5','10':'5','12':'5','17':'5','20':'5','27':'5','29':'5','36':'1,5','37':'1,5','38':'1,5','39':'2','49':'5','51':'5',
         '54':'5','90':'1,5','91':'1','93':'1,5','94':'1,5','95':'1,5','98':'5','104':'5','105':'5','107':'5','108':'5','109':'5','141':'1,5','142':'1,5','143':'5','155':'5','167':'5','169':'5','183':'4,5'}),
 'rikoslaki_39-1889': dict(fn='rikoslaki_39-1889.html', name='Rikoslaki', id='39/1889', url='https://www.finlex.fi/fi/lainsaadanto/1889/39',
   pick={'21:13':'4','21:14':'4','21:15':'4'}),
 'tyosopimuslaki_55-2001': dict(fn='tyosopimuslaki_55-2001.html', name='Työsopimuslaki', id='55/2001', url='https://www.finlex.fi/fi/lainsaadanto/2001/55',
   pick={'1:3':'4','1:4':'4','2:1':'4','2:2':'4','2:3':'4','2:4':'4','2:11':'4','2:13':'4','3:1':'4','3:2':'4','6:2':'4','6:3':'4','6:7':'4','7:2':'4','8:1':'4'}),
 'tyoaikalaki_872-2019': dict(fn='tyoaikalaki_872-2019_1.html', name='Työaikalaki', id='872/2019', url='https://www.finlex.fi/fi/lainsaadanto/2019/872', pick={'2:3':'4','2:4':'4','3:8':'4','3:9':'4','5:18':'4','6:24':'4','6:25':'4','6:26':'4','6:27':'4','7:30':'4','7:31':'4'}),
 'vuosilomalaki_162-2005': dict(fn='vuosilomalaki_162-2005.html', name='Vuosilomalaki', id='162/2005', url='https://www.finlex.fi/fi/lainsaadanto/2005/162', pick={'2:5':'4','2:8':'4','5:20':'4','5:23':'4'}),
 'tyoterveyshuoltolaki_1383-2001': dict(fn='tyoterveyshuoltolaki_1383-2001.html', name='Työterveyshuoltolaki', id='1383/2001', url='https://www.finlex.fi/fi/lainsaadanto/2001/1383', pick={'2:4':'4','2:10':'4','3:13':'4','4:19':'4'}),
 'tyoturvallisuuslaki_738-2002': dict(fn='tyoturvallisuuslaki_738-2002.html', name='Työturvallisuuslaki', id='738/2002', url='https://www.finlex.fi/fi/lainsaadanto/2002/738',
   pick={'2:8':'4','2:9':'4','2:10':'4','2:14':'4','4:18':'4','4:19':'4','4:20':'4','4:23':'4','5:24':'4','5:25':'4','5:27':'4','5:28':'4','5:29':'4','5:30':'4','5:31':'4','5:44':'4','5:45':'4','5:46':'4'}),
 'yhdenvertaisuuslaki_1325-2014': dict(fn='yhdenvertaisuuslaki_1325-2014.html', name='Yhdenvertaisuuslaki', id='1325/2014', url='https://www.finlex.fi/fi/lainsaadanto/2014/1325',
   pick={'1:2':'2,3','3:8':'1,2,3','3:10':'2,3','3:11':'2,3','3:13':'2,3','3:14':'1,3','3:15':'1,2'}),
 'pelastuslaki_379-2011': dict(fn='pelastuslaki_379-2011.html', name='Pelastuslaki', id='379/2011', url='https://www.finlex.fi/fi/lainsaadanto/2011/379',
   pick={'2:3':'1,5','2:4':'5','2:8':'1,5'}),
}
problems = []
for folder, A in ACTS.items():
    soup = load(A['fn'])
    raw = open(UP + A['fn'], encoding='utf-8', errors='ignore').read()
    m = re.search(r'ajantasa/(\d{4}-\d{2}-\d{2})', raw)
    version = m.group(1) if m else 'unknown'
    secs = sections(soup)
    byk = {}
    for x in secs:
        byk.setdefault(f"{x['chp']}:{x['num']}" if A['id'] != '320/2017' and A['id'] != '729/2018' else x['num'], x)
    keys = list(byk) if isinstance(A['pick'], str) else list(A['pick'])
    default_area = A['pick'].split(':')[1] if isinstance(A['pick'], str) else None
    kept = 0
    for k in keys:
        x = byk.get(k)
        area = default_area or A['pick'][k]
        if not x: problems.append(f"{folder} {k}: section not found"); continue
        txt = tidy(sec_text(x['sec']))
        head_text, blocks = momentit(x['sec'], RETRIEVED)
        in_force_blocks = [b for b in blocks if b['status'] == 'in_force']
        other_blocks = [b for b in blocks if b['status'] != 'in_force']
        first, _, old_rest = txt.partition('\n')
        head_lines = [l for l in tidy(head_text).split('\n') if l.strip()]
        if head_lines: first = head_lines[0]
        rest = '\n\n'.join(tidy(b['text']) for b in in_force_blocks)
        if not other_blocks and re.sub(r'\n+', '\n', tidy('\n'.join(head_lines[1:] + [rest]))) != re.sub(r'\n+', '\n', old_rest):
            problems.append(f'{folder} {k}: momentti split changed a section with no authorial note')
        mm = re.match(r'^(\d+\s?[a-z]?)\s?§\s?(\(.*?\))?\s*(.*)$', first)
        title = (mm.group(3) if mm else first).strip()
        if not title:
            for ln in head_lines[1:] + rest.split('\n'):
                if not re.match(r'^\(\d', ln.strip()) and ln.strip(): title = ln.strip()[:80]; break
        momentti_notes = '; '.join(f"momentti {b['momentti']}: in force until {b['until']}" for b in in_force_blocks if b['until'] and b['momentti']) or None
        amend_all = re.findall(r'\((\d{1,2}\.\d{1,2}\.\d{4}/\d+)\)', txt)
        status = 'in_force'
        if re.search(r'on kumottu|kumottu L:lla|^\(kumottu', txt[:200], re.I): status = 'repealed'
        if is_english(txt):
            problems.append(f"{folder} {k}: section text is ENGLISH in the saved file -> excluded"); status = 'language_mismatch'
        sec_label = re.sub(r'\s+', ' ', mm.group(1)).strip() if mm else x['num']
        meta = dict(source=A['name'], source_id=A['id'], source_type='law', section=(f"{sec_label} §" + (f" (luku {x['chp']})" if x['chp'] and A['id'] not in ('320/2017','729/2018') else '')),
                    title=title, version_date=version, effective_from=(f'in force on {RETRIEVED}' if momentti_notes else 'unknown (section-level)'), last_amendments=', '.join(sorted(set(amend_all), key=lambda a: tuple(int(v) for v in a.split('/')[0].split('.'))[::-1])[-3:]) or 'none',
                    status=status, language='fi', url=A['url'], retrieved=RETRIEVED, original_file=A['fn'])
        use = 'yes' if status == 'in_force' else 'no'
        nm = f"{x['chp']}-{x['num']}" if A['id'] not in ('320/2017','729/2018') else x['num']
        heading = f"{sec_label} § {mm.group(2) or ''}".strip() if mm else f"{x['num']} §"
        body = (f'{heading} {title}'.strip() if title else heading) + '\n\n' + rest
        if momentti_notes: meta['momentti_notes'] = momentti_notes
        write(folder, nm.replace(':','-'), meta, body, f"{A['name']} {x['num']} § {title}", area, use); kept += 1
        if other_blocks:
            future = [b for b in other_blocks if b['status'] == 'not_yet_in_force']
            other_status = 'not_yet_in_force' if future else 'superseded'
            starts = sorted(b['effective_from'] for b in future if b['effective_from'])
            other_meta = dict(meta, status=other_status,
                              effective_from=(starts[0] if starts else 'n/a'),
                              title=f'{title} ({other_status})',
                              note='Wording that is NOT in force today. Never use it for questions.')
            other_meta.pop('momentti_notes', None)
            other_body = (f'{heading} {title}'.strip() if title else heading) + '\n' + '\n\n'.join(tidy(b['text']) for b in other_blocks)
            write(folder, nm.replace(':','-') + '_' + other_status, other_meta, other_body,
                  f"{A['name']} {x['num']} § {title} ({other_status})", '', 'no')
    manifest.append(dict(folder=folder, source=A['name'], id=A['id'], original=A['fn'], version_date=version, sections_kept=kept, sha256=hashlib.sha256(open(UP+A['fn'],'rb').read()).hexdigest()))

# ---------------------------------------------------------------- PDFs
def pdf_text(fn):
    from pypdf import PdfReader
    out = []
    for pg in PdfReader(UP + fn).pages:
        for l in (pg.extract_text() or '').split('\n'):
            s = l.strip()
            if re.match(r'^(traficom\.fi|\d+ ?\(\d+\)|Määräys|Perustelumuistio|Dnro\s+TRAFICOM.*|29\.6\.2026|Liikenne- ja viestintävirasto( Traficom.*)?|p\. 029 534 5000.*|Määräys\s+\d+ ?\(\d+\).*)$', s): continue
            out.append(s)
    return '\n'.join(out)

LISTSTART = re.compile(r'^(\d+\)|[a-zäö]\)|\d+\. |\d(\.\d)? [A-ZÅÄÖ])')
CONJ = {'ja', 'tai', 'sekä', 'eli', 'että', 'sekä'}
def norm(t, unwrap=True):
    if not unwrap: return re.sub(r'\n{3,}', '\n\n', dehyphenate(t)).strip()
    out = []
    for l in t.split('\n'):
        l = l.strip()
        if not l: out.append(''); continue
        if out and out[-1] and not LISTSTART.match(l) and not out[-1].endswith(('.', ':', ';', '?')) and not (LISTSTART.match(out[-1]) and len(out[-1]) < 60 and re.match(r'^\d(\.\d)? ', out[-1])):
            if out[-1].endswith('-') and l[0].islower() and l.split()[0] not in CONJ: out[-1] = out[-1][:-1] + l
            else: out[-1] += ' ' + l
        else: out.append(l)
    return re.sub(r'\n{3,}', '\n\n', '\n'.join(out)).strip()

def split_by(text, pat):
    ms = list(re.finditer(pat, text, re.M)); parts = []
    for i, m in enumerate(ms):
        parts.append((m, text[m.start(): ms[i+1].start() if i+1 < len(ms) else len(text)]))
    return text[:ms[0].start()] if ms else text, parts

base = dict(language='fi', retrieved=RETRIEVED)
# --- Syllabus 697199
T = pdf_text('koulutukset_697199.pdf')
body = T[re.search(r'^1 Soveltamisala\s*\nTällä', T, re.M).start():]
pre, parts = split_by(body, r'^(\d(?:\.\d)?) (?=[A-ZÅÄÖ][^\n]{3,90}$)')
syl = dict(source='Taksiliikenteen koulutukset (Traficom-määräys)', source_id='TRAFICOM/697199/03.04.03.00/2025', source_type='regulation',
           version_date='2026-06-29', effective_from='2026-09-01', last_amendments='none', status='in_force', url='https://www.finlex.fi/fi/viranomaiset/maarayskokoelmat/traficom-tieliikenne/2026/11',
           original_file='koulutukset_697199.pdf', **base)
SYL = {'1':('Soveltamisala','','no'), '2':('Määritelmät','','no'), '3':('Koulutuksen toteuttaminen','','no'), '3.1':('Koulutus','','no'), '3.2':('Opetustilat','','no'), '3.3':('Koulutuskalusto ja -välineet','','no'),
       '5':('Taksinkuljettajan täydennyskoulutus','','no'), '6':('Erityisryhmien kuljettajakoulutus (yleistä)','2','no'), '6.1':('Erityisryhmiin kuuluvien asiakkaiden kohtaaminen','1,2','yes'),
       '6.2':('Toimintarajoitteisten ja muiden erityistä tukea tarvitsevien asiakkaiden avustaminen','1,2','yes'), '6.3':('Koulu- ja päivähoitokuljetuksiin liittyvät erityiskysymykset','1,5','yes'),
       '7':('Taksiliikenteen yrittäjäkoulutus','','no'), '8':('Siirtymämääräykset','','no')}
NOTE = {'5':'EXCLUDED: supplementary training for experienced drivers; in force only until 31.8.2034; not content of the new-driver exam',
        '7':'EXCLUDED: entrepreneur training / entrepreneur exam, not the taxi-driver exam',
        '6':'SCOPE NOTE: this is the separate special-group driver training; deeper than the basic-exam syllabus (section 4). Use only at basic level for exam questions.',
        '6.1':'SCOPE NOTE: special-group driver training (deeper than section 4). Use only at basic level.', '6.2':'SCOPE NOTE: special-group driver training (deeper than section 4). Use only at basic level.', '6.3':'SCOPE NOTE: school/day-care transport training content.'}
for m, txt in parts:
    n = m.group(1); head = txt.split('\n', 1)[0]
    body_t = norm(txt.split('\n', 1)[1] if '\n' in txt else '')
    if n == '4':
        intro, items = split_by(body_t, r'^([1-5])\) ')
        write('koulutukset_697199', 's4-intro', dict(syl, section='4 (peruskoulutus)', title='Taksinkuljettajan peruskoulutus – johdanto'), head + '\n' + norm(intro), 'Syllabus 4 Taksinkuljettajan peruskoulutus (intro)', '', 'no')
        names = {'1':'Matkustajien avustaminen ja turvallisuudesta huolehtiminen','2':'Eri matkustajaryhmien erityistarpeet','3':'Taksipalvelujen asiakaspalvelutilanteet','4':'Kuljettajan oikeudet ja velvollisuudet','5':'Kuljetusten ja liikenteen turvallisuuteen vaikuttavat tekijät'}
        for im, it in items:
            k = im.group(1)
            write('koulutukset_697199', f's4-{k}', dict(syl, section=f'4 kohta {k}) – peruskoulutus', title=names[k]), norm(it), f'Syllabus 4.{k} {names[k]}', k, 'yes')
        continue
    t, a, use = SYL.get(n, (head, '', 'no'))
    meta = dict(syl, section=n, title=t)
    if n in NOTE: meta['note'] = NOTE[n]
    if n.startswith('6'): meta['basic_level_only'] = 'yes'
    write('koulutukset_697199', f's{n}', meta, head + '\n' + body_t, f'Syllabus {n} {t}', a, use)

# --- Exam regulation 697114
T = pdf_text('kokeet_697114.pdf')
body = T[re.search(r'^1 Soveltamisala\s*\nTällä', T, re.M).start():]
pre, parts = split_by(body, r'^(\d(?:\.\d)?) (?=[A-ZÅÄÖ][^\n]{3,90}$)')
ex = dict(source='Taksiliikenteen kokeet (Traficom-määräys)', source_id='TRAFICOM/697114/03.04.03.00/2025', source_type='regulation', version_date='2026-06-29', effective_from='2026-09-01',
          last_amendments='none', status='in_force', url='https://www.finlex.fi/fi/viranomaiset/maarayskokoelmat/traficom-tieliikenne/2026/12', original_file='kokeet_697114.pdf', **base)
for m, txt in parts:
    n = m.group(1); head, _, rest = txt.partition('\n'); t = head.strip()
    meta = dict(ex, section=n, title=t)
    use = 'blueprint-only' if n in ('3', '5', '5.1', '6', '6.1') else 'no'
    if n in ('5.2', '6.2'): meta['note'] = 'EXCLUDED: entrepreneur exam (yrittäjäkoe), not the taxi-driver exam'
    write('kokeet_697114', f's{n}', meta, head + '\n' + norm(rest, unwrap=n not in ('6','6.1','6.2')), f'Exam regulation {n} {t}', '', use)

# --- Memorandum (supporting, not law)
T = pdf_text('koulutukset_697199_Perustelumuistio.pdf')
T = T[T.index('Taksiliikenteen koulutukset'):]
mem = dict(source='Perustelumuistio: Taksiliikenteen koulutukset', source_id='TRAFICOM/697199/03.04.03.00/2025 (perustelumuistio 29.6.2026)', source_type='supporting_not_law', version_date='2026-06-29',
           effective_from='n/a', last_amendments='none', status='supporting_not_law', url='https://www.finlex.fi/fi/viranomaiset/maarayskokoelmat/traficom-tieliikenne/2026/11',
           original_file='koulutukset_697199_Perustelumuistio.pdf', note='Explanatory memorandum. Non-binding. May support a question but must never be presented as a legal obligation.', **base)
pre, parts = split_by(T, r'^(?:(\d(?:\.\d)?) kohdassa \(|Kohdassa (\d(?:\.\d)?) (?:\(|luetellaan))')
write('perustelumuistio_697199', 'background', dict(mem, section='Tausta, lausuntopalaute, vaikutukset', title='Määräyksen tausta ja vaikutukset'), norm(pre), 'Memorandum: background & consultation', '', 'no')
seen = {}
MEM_AREAS = {'4':'1,2,3,4,5','6':'2','6.1':'1,2','6.2':'1,2','6.3':'1,5'}
for m, txt in parts:
    n = m.group(1) or m.group(2); seen[n] = seen.get(n, 0) + 1
    nm = f'k{n}' + ('' if seen[n] == 1 else f'_{chr(96+seen[n])}')
    a = MEM_AREAS.get(n, ''); use = 'yes' if a else 'no'
    note = {'5':'EXCLUDED: supplementary training (until 31.8.2034)', '7':'EXCLUDED: entrepreneur training'}.get(n)
    meta = dict(mem, section=f'kohta {n}', title=f'Perustelut kohdalle {n}')
    if note: meta['note'] = note
    if n.startswith('6'): meta['basic_level_only'] = 'yes'
    write('perustelumuistio_697199', nm, meta, norm(txt), f'Memorandum, kohta {n}', a, use)

# --- Commentary (excluded)
T = norm(pdf_text('koulutukset_697199_Kommenttikooste.pdf'), unwrap=False)
write('perustelumuistio_697199', 'kommenttikooste', dict(mem, source='Kommenttikooste (lausuntopalaute ja Traficomin vastaukset)', section='koko asiakirja', title='Kommenttikooste', original_file='koulutukset_697199_Kommenttikooste.pdf',
      note='Consultation feedback with Traficom replies. NOT a source for questions. Kept for reference only.'), T, 'Commentary summary (consultation feedback)', '', 'no')


# --- Traficom guide: travelling with an assistance dog (supporting, not law)
T = pdf_text('traficom_avustava_koira.pdf')
T = '\n'.join(l for l in T.split('\n') if not re.match(r'^\d{1,2}$', l.strip()))
koira = dict(source='Opas: Avustavan koiran kanssa joukkoliikenteessa (Traficom)',
             source_id='Traficom-opas 11.11.2024', source_type='supporting_not_law',
             version_date='2024-11-11', effective_from='n/a', last_amendments='none',
             status='supporting_not_law',
             url='https://traficom.fi/sites/default/files/media/publication/Opas_avustavan_koiran_kanssa_joukkoliikenteessa111124.pdf',
             original_file='traficom_avustava_koira.pdf',
             note='Traficom guidance, not law. Traficom asks that it be used in bus and taxi driver training. May support a question but must never be presented as a legal obligation.',
             **base)
write('traficom_avustava_koira', 'opas', dict(koira, section='koko opas', title='Avustavan koiran kanssa joukkoliikenteessa'),
      norm(T), 'Traficom guide: travelling with an assistance dog', '1,2', 'yes')

# ---------------------------------------------------------------- INDEX, MANIFEST, notes
rows = ['# Knowledge-base index', '', 'Generated by tools/build_kb.py on ' + RETRIEVED + '. Agents: read this file first, then open ONLY the files you need for the requested area.',
        'Use only rows with use_for_questions = yes and status = in_force (law/regulation) or supporting_not_law (memorandum, support only).', '',
        'Areas: 1 passenger assistance & safety | 2 special passenger groups | 3 customer service | 4 driver rights & obligations | 5 transport & traffic safety', '',
        '| path | title | type | status | areas | use |', '|---|---|---|---|---|---|']
for r in index: rows.append('| ' + ' | '.join(str(c).replace('|', '/') for c in r) + ' |')
open(f'{ROOT}/index.md', 'w', encoding='utf-8', newline='\n').write('\n'.join(rows) + '\n')
json.dump(dict(built=RETRIEVED, sources=manifest, files=len(index)), open(f'{ROOT}/manifest.json', 'w', encoding='utf-8', newline='\n'), indent=1, ensure_ascii=False)
open(f'{BUILDER}/build_problems.txt', 'w', encoding='utf-8', newline='\n').write('\n'.join(problems) or 'none')
print('files:', len(index)); print('problems:', problems)
