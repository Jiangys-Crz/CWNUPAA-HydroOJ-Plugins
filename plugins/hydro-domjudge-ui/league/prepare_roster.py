"""Prepare a private, reusable Hydro import from the league registration workbook."""
import argparse
import json
import os
import re
import secrets
from pathlib import Path

from openpyxl import load_workbook


HEADERS = ('学校代码', '学号', '姓名', '入学年级', '北电科组别（手动）', '联赛参评', '校内参评',
           '校内编号', '热身用户名', '热身密码', '正式用户名', '正式密码')
SCHOOLS = {'BESTI', 'CWNU', 'XJU', 'SCMU'}


def prepare(source):
    book = load_workbook(source, read_only=True, data_only=False)
    try:
        sheet = book['账号导入']
        iterator = iter(sheet.rows)
        header = [cell.value for cell in next(iterator)]
        if any(header.count(h) != 1 for h in HEADERS):
            raise ValueError('账号导入工作表缺少必填表头，或有重复表头')
        indices = [header.index(h) for h in HEADERS]
        people, identities, numbers = [], set(), set()
        for row_number, cells in enumerate(iterator, 2):
            values = [cells[i].value for i in indices]
            if all(v is None or v == '' for v in values):
                continue
            def fail(message):
                raise ValueError(f'账号导入第 {row_number} 行，{message}')
            if any(cells[i].data_type == 'f' for i in indices):
                fail('请将公式转换为实际填报值')
            school, student, name, year, group, league, local, number = values[:8]
            if school not in SCHOOLS:
                fail('学校代码无效')
            if not isinstance(student, str) or not student.strip() or not isinstance(name, str) or not name.strip():
                fail('请填写文本学号和姓名')
            if not isinstance(number, str) or not re.fullmatch(r'\d{3,}', number, re.ASCII):
                fail('校内编号应为保留前导零的文本，例如 001')
            if not re.fullmatch(r'[0-9]{4}', str(year)):
                fail('入学年级应为四位年份')
            year = int(year)
            if league not in ('是', '否') or local not in ('是', '否'):
                fail('联赛参评和校内参评必须由学校确认为是或否')
            if school == 'BESTI' and group not in ('新生', '老生'):
                fail('北电科需要手动填写新生或老生')
            if school != 'BESTI' and group not in (None, ''):
                fail('其他学校的北电科组别必须留空')
            if league == '是' and (year != 2026 or (school == 'BESTI' and group != '新生')):
                fail('联赛参评与新生资格冲突')
            eligible_years = {'CWNU': (2026,), 'XJU': (2025, 2026), 'SCMU': ()}
            if local == '是' and school in eligible_years and year not in eligible_years[school]:
                fail('校内参评与该校的选拔或评奖规则冲突')
            student = student.strip()
            if (school, student) in identities or (school, number) in numbers:
                fail('校内学号或校内编号重复')
            identities.add((school, student))
            numbers.add((school, number))
            person = {'school': school, 'studentId': student, 'name': name.strip(), 'enrollmentYear': year,
                      'localNumber': number, 'leagueEligible': league == '是', 'schoolEligible': local == '是'}
            if group:
                person['schoolGroup'] = group
            for stage, prefix, start in [('warmup', 'wu', 8), ('final', 'ft', 10)]:
                username = f'{prefix}_{school.lower()}_{number}'
                supplied, password = values[start:start+2]
                if supplied not in (None, '', username):
                    fail('阶段用户名与学校和校内编号不一致')
                if password not in (None, '') and not isinstance(password, str):
                    fail('密码必须按文本保存')
                person[stage] = {'username': username, 'password': password or secrets.token_urlsafe(15)}
            if person['warmup']['password'] == person['final']['password']:
                fail('热身和正式密码必须独立')
            people.append(person)
        if not people:
            raise ValueError('名单为空')
        return people
    finally:
        book.close()


def write_completed_workbook(source, people, stream):
    book = load_workbook(source)
    try:
        sheet = book['账号导入']
        columns = {cell.value: cell.column for cell in sheet[1]}
        by_number = {(p['school'], p['localNumber']): p for p in people}
        for row in range(2, sheet.max_row + 1):
            person = by_number.get((sheet.cell(row, columns['学校代码']).value, sheet.cell(row, columns['校内编号']).value))
            if not person:
                continue
            for stage, label in [('warmup', '热身'), ('final', '正式')]:
                for field, suffix in [('username', '用户名'), ('password', '密码')]:
                    cell = sheet.cell(row, columns[label + suffix])
                    cell.value = person[stage][field]
                    cell.data_type = 's'
                    cell.number_format = '@'
        book.save(stream)
    finally:
        book.close()


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('workbook', type=Path)
    cli.add_argument('output', type=Path, help='新的私有 .json 导入文件，或补齐四列的 .xlsx 工作簿副本')
    args = cli.parse_args()
    suffix = args.output.suffix.lower()
    if suffix not in ('.json', '.xlsx'):
        cli.error('输出文件扩展名应为 .json 或 .xlsx')
    people = prepare(args.workbook)
    fd = os.open(args.output, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, 'O_BINARY', 0), 0o600)
    try:
        with os.fdopen(fd, 'wb') as f:
            if suffix == '.xlsx':
                write_completed_workbook(args.workbook, people, f)
            else:
                f.write(json.dumps(people, ensure_ascii=False, indent=2).encode('utf-8'))
    except BaseException:
        args.output.unlink(missing_ok=True)
        raise
    print(f'{len(people)} 名选手，{2 * len(people)} 个阶段账号')
