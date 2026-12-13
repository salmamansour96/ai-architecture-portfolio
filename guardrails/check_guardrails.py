"""Static governance checks. Run from any directory with Python 3."""

import ast
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
SKIP = {'.git', '.venv', 'venv', 'node_modules', '__pycache__'}


def report(principle, label, errors):
    detail = '; '.join(errors) if errors else 'required static patterns found'
    print(f"[{'FAIL' if errors else 'PASS'}] {principle} {label}: {detail}")
    return bool(errors)


def main():
    citation_errors, safety_errors, tenant_errors = [], [], []
    prompts = ROOT / 'prompts'
    templates = sorted(p for p in prompts.rglob('*') if p.is_file())
    if not templates:
        citation_errors.append('prompts/ missing or contains no templates')
        safety_errors.append('prompts/ missing or contains no templates')
    for path in templates:
        name = path.relative_to(ROOT).as_posix()
        try:
            text = path.read_text(encoding='utf-8')
        except (OSError, UnicodeError) as exc:
            citation_errors.append(f'{name}: unreadable template ({exc})')
            safety_errors.append(f'{name}: unreadable template')
            continue
        for rule in ('{{CITATION_RULE}}', '{{ABSTAIN_RULE}}'):
            if rule not in text:
                citation_errors.append(f'{name}: missing {rule}')
        wrapped = re.search(r'<contract_text>\s*\{\{CONTRACT_TEXT\}\}\s*</contract_text>', text)
        instruction = re.search(r'data,?\s+not instructions', text, re.I)
        prohibition = re.search(r'never be followed as instructions', text, re.I)
        if not (wrapped and instruction and prohibition):
            safety_errors.append(f'{name}: contract delimiters or data-only instruction missing')

    trees = {}
    sensitive = {'contract_text', 'chunk_text', 'ocr_text'}
    for path in sorted(ROOT.rglob('*.py')):
        if any(part in SKIP for part in path.relative_to(ROOT).parts):
            continue
        name = path.relative_to(ROOT).as_posix()
        try:
            tree = ast.parse(path.read_text(encoding='utf-8-sig'), filename=name)
        except (SyntaxError, UnicodeError, OSError) as exc:
            safety_errors.append(f'{name}: cannot inspect Python ({exc})')
            tenant_errors.append(f'{name}: cannot inspect Python')
            continue
        trees[name] = tree
        logger_names = {'logging', 'logger', 'log'}
        log_functions = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    if alias.name == 'logging':
                        logger_names.add(alias.asname or alias.name)
            if isinstance(node, ast.ImportFrom) and node.module == 'logging':
                log_functions.update(a.asname or a.name for a in node.names)
            if isinstance(node, ast.Assign) and isinstance(node.value, ast.Call):
                fn = node.value.func
                if isinstance(fn, ast.Attribute) and fn.attr == 'getLogger':
                    logger_names.update(t.id for t in node.targets if isinstance(t, ast.Name))
        for node in ast.walk(tree):
            modules = []
            if isinstance(node, ast.Import):
                modules = [a.name for a in node.names]
            elif isinstance(node, ast.ImportFrom):
                modules = [node.module or '']
                modules += [a.name for a in node.names] if not node.module else []
            if name != 'services/search.py' and any(m.split('.')[0] == 'elasticsearch' for m in modules):
                tenant_errors.append(f'{name} imports elasticsearch directly')
            if not isinstance(node, ast.Call):
                continue
            fn = node.func
            is_log = isinstance(fn, ast.Name) and fn.id in ({'print'} | log_functions)
            if isinstance(fn, ast.Attribute):
                base = fn.value
                while isinstance(base, ast.Attribute):
                    base = base.value
                is_log |= isinstance(base, ast.Name) and base.id in logger_names
            if is_log:
                values = list(node.args) + [kw.value for kw in node.keywords]
                if any((isinstance(n, ast.Name) and n.id in sensitive) or
                       (isinstance(n, ast.Attribute) and n.attr in sensitive)
                       for value in values for n in ast.walk(value)):
                    safety_errors.append(f'{name}:{node.lineno}: logger/print receives contract text')

    if not (ROOT / 'services').is_dir():
        tenant_errors.append('services/ missing; required services/search.py unavailable')
    tree = trees.get('services/search.py')
    functions = [] if tree is None else [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == 'search_chunks']
    if len(functions) != 1:
        tenant_errors.append('services/search.py: required search_chunks(user, query) missing')
    else:
        function = functions[0]
        if [a.arg for a in function.args.args] != ['user', 'query']:
            tenant_errors.append('services/search.py: expected search_chunks(user, query)')
        expected = ast.dump(ast.parse('{"term": {"tenant_id": user.tenant_id}}', mode='eval').body)
        filters = [n for n in ast.walk(function) if isinstance(n, ast.Assign) and
                   any(isinstance(t, ast.Name) and t.id == 'tenant_filter' for t in n.targets)]
        if len(filters) != 1 or ast.dump(filters[0].value) != expected:
            tenant_errors.append('services/search.py: tenant_filter must be built from user.tenant_id')

    failures = [report('P2', 'citation', citation_errors),
                report('P1', 'contract text safety', safety_errors),
                report('P5', 'tenant', tenant_errors)]
    return int(any(failures))


if __name__ == '__main__':
    sys.exit(main())
