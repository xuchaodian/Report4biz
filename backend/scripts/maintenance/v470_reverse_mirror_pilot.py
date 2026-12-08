#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
v1.13.470 试点：把「总部下发只读镜像」反转为「子公司自有源 → 总部只读镜像」

背景（2026-12-08 确认的业务口径）：
  子公司账号是「我的门店」的日常维护方（增 / 删 / 改），总公司按需同步子公司的更新。
  现状正好相反：总部 26 名下 963 行为自有源，4 个地区子公司各持分区只读镜像。

试点范围：仅 user27（118 家店），其余 3 个子公司（user4 604 / user18 121 / user25 120）不动。

为什么后端零改动：
  syncCore.buildPlan 已有镜像刷新分支 ——
    mirror = SELECT * WHERE user_id=target AND origin_user_id=source AND origin_row_id=row.id
    if (mirror) → diffFields → counts.updated++   （走 UPDATE，不经过业务键判重）
  只要把总部行改造成「指向子公司行」的镜像，之后前端「子公司 → 集团」拉取就会自动刷成「更新 N」。

映射来源（零猜测）：
  成员行 m 的 origin_row_id 本来就指向总部行 o.id（历史下发时写入），直接沿用。

⚠️ 生产执行铁律：后端是 sql.js **内存库**，⛔ 直接改磁盘文件会被内存库覆盖。
   必须：pm2 stop webgis-backend → 执行本脚本 --apply → pm2 start webgis-backend。
"""

import argparse
import json
import os
import sqlite3
import sys
import time

MEMBER_USER = 27          # 试点子公司
OWNER_USER = 26           # 总部（泉膳中国）
KIND = 'markers'


def display_name(conn, uid):
    """与 backend/src/routes/sync.js::displayName 同口径：company 优先，其次 username。

    ⚠️ 必须取**子公司**的名字，不能写死总部公司名 —— 总部侧只读镜像的 403 文案是
    「该门店由「{origin_owner}」同步维护，不能在此修改」，写错就变成总部指向自己。
    """
    row = conn.execute('SELECT company, username FROM users WHERE id = ?', (uid,)).fetchone()
    if not row:
        return '账号 #%d' % uid
    return (row[0] or '').strip() or (row[1] or '').strip() or ('账号 #%d' % uid)


def open_db(path, readonly):
    if readonly:
        uri = 'file:%s?mode=ro' % path
        return sqlite3.connect(uri, uri=True)
    return sqlite3.connect(path)


def collect_pairs(conn):
    """取「成员镜像行 → 总部源行」的配对，并逐条校验前置条件。"""
    rows = conn.execute(
        "SELECT id, origin_row_id, store_code, name, latitude, longitude, "
        "       sync_readonly, origin_user_id, origin_owner, sync_batch_id "
        "  FROM %s "
        " WHERE user_id = ? AND merged_into IS NULL AND sync_readonly = 1 "
        "   AND origin_user_id = ? "
        " ORDER BY id" % KIND,
        (MEMBER_USER, OWNER_USER)
    ).fetchall()

    pairs, problems = [], []
    for (mid, oid, mcode, mname, mlat, mlng, mro, morigin, mowner, mbatch) in rows:
        if oid is None:
            problems.append({'memberId': mid, 'name': mname, 'reason': 'origin_row_id 为空，无法定位总部行'})
            continue
        o = conn.execute(
            "SELECT id, user_id, store_code, name, sync_readonly, origin_user_id, merged_into "
            "  FROM %s WHERE id = ?" % KIND, (oid,)
        ).fetchone()
        if not o:
            problems.append({'memberId': mid, 'name': mname, 'reason': '总部行 id=%s 不存在' % oid})
            continue
        (oid2, ouid, ocode, oname, oro, oorigin, omerged) = o
        if ouid != OWNER_USER:
            problems.append({'memberId': mid, 'name': mname, 'reason': '总部行 user_id=%s ≠ %s' % (ouid, OWNER_USER)})
            continue
        if omerged is not None:
            problems.append({'memberId': mid, 'name': mname, 'reason': '总部行已软删（merged_into=%s）' % omerged})
            continue
        if (ocode or '').strip() != (mcode or '').strip():
            problems.append({'memberId': mid, 'name': mname,
                             'reason': 'store_code 不一致：成员=%r 总部=%r' % (mcode, ocode)})
            continue
        if oro != 0 or oorigin is not None:
            problems.append({'memberId': mid, 'name': mname,
                             'reason': '总部行状态非自有（sync_readonly=%s origin_user_id=%s），可能已被改过' % (oro, oorigin)})
            continue
        pairs.append({
            'memberId': mid, 'ownerId': oid2,
            'storeCode': mcode, 'name': mname,
            # 回滚所需原值（成员行）
            'm_before': {'sync_readonly': mro, 'origin_user_id': morigin,
                         'origin_row_id': oid, 'origin_owner': mowner, 'sync_batch_id': mbatch},
        })
    return pairs, problems


def build_rollback_sql(pairs):
    lines = ['-- v1.13.470 回滚脚本（反向还原）', '-- 用法：停 pm2 后 sqlite3 webgis.db < 本文件；再起 pm2', 'BEGIN IMMEDIATE;']
    for p in pairs:
        b = p['m_before']
        lines.append(
            "UPDATE %s SET sync_readonly=%d, origin_user_id=%s, origin_row_id=%s, origin_owner=%s, sync_batch_id=%s "
            "WHERE id=%d AND user_id=%d;"
            % (KIND, b['sync_readonly'],
               'NULL' if b['origin_user_id'] is None else b['origin_user_id'],
               'NULL' if b['origin_row_id'] is None else b['origin_row_id'],
               "NULL" if b['origin_owner'] is None else "'%s'" % b['origin_owner'].replace("'", "''"),
               'NULL' if b['sync_batch_id'] is None else b['sync_batch_id'],
               p['memberId'], MEMBER_USER)
        )
        lines.append(
            "UPDATE %s SET sync_readonly=0, origin_user_id=NULL, origin_row_id=NULL, origin_owner=NULL, sync_batch_id=NULL "
            "WHERE id=%d AND user_id=%d;"
            % (KIND, p['ownerId'], OWNER_USER)
        )
    lines.append('COMMIT;')
    return '\n'.join(lines) + '\n'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--db', default='/var/www/Report4biz/backend/database/webgis.db')
    ap.add_argument('--apply', action='store_true', help='真正写库（默认只读 dry-run）')
    ap.add_argument('--rollback-out', default='/tmp/v470_rollback.sql')
    args = ap.parse_args()

    if not os.path.exists(args.db):
        print('❌ 库不存在：%s' % args.db)
        return 2

    readonly = not args.apply
    conn = open_db(args.db, readonly)
    pairs, problems = collect_pairs(conn)

    print('=' * 72)
    print('v1.13.470 试点迁移：user%d（%d 家）→ 改造成 user%d 的只读镜像' % (MEMBER_USER, len(pairs), OWNER_USER))
    print('模式：%s' % ('APPLY（写库）' if args.apply else 'DRY-RUN（只读）'))
    print('库：%s' % args.db)
    print('=' * 72)
    print('配对成功：%d 行' % len(pairs))
    print('校验失败：%d 行' % len(problems))
    for p in problems[:20]:
        print('  ⚠️  %s  %s  ← %s' % (p['memberId'], p.get('name', ''), p['reason']))
    if problems:
        print('⛔ 存在校验失败行，为保证「全成功或全不做」，本次不写库。先查清再跑。')
        return 3
    if not pairs:
        print('⛔ 没有可迁移的配对行')
        return 3

    sample = pairs[:3]
    print('\n样本（前 3 对）：')
    for p in sample:
        print('  成员行 %s ←→ 总部行 %s  %s  %s' % (p['memberId'], p['ownerId'], p['storeCode'], p['name']))

    rb = build_rollback_sql(pairs)
    with open(args.rollback_out, 'w', encoding='utf-8') as f:
        f.write(rb)
    print('\n回滚脚本已写入：%s（%d 条 UPDATE ×2）' % (args.rollback_out, len(pairs)))

    plan_json = '/tmp/v470_plan.json'
    with open(plan_json, 'w', encoding='utf-8') as f:
        json.dump({'memberUser': MEMBER_USER, 'ownerUser': OWNER_USER,
                   'count': len(pairs), 'pairs': pairs}, f, ensure_ascii=False, indent=1)
    print('迁移计划已写入：%s' % plan_json)

    if not args.apply:
        print('\nDRY-RUN 结束，未写库。确认无误后加 --apply，且必须先 pm2 stop webgis-backend。')
        conn.close()
        return 0

    # ---------- 写库 ----------
    source_label = display_name(conn, MEMBER_USER)
    print('\n总部镜像行的 origin_owner（403 文案里的来源方）：%s' % source_label)
    conn.close()
    conn = open_db(args.db, False)
    conn.execute('PRAGMA foreign_keys = ON')
    t0 = time.time()
    conn.execute('BEGIN IMMEDIATE')
    try:
        for p in pairs:
            # ① 成员行 → 自有源
            r1 = conn.execute(
                "UPDATE %s SET sync_readonly = 0, origin_user_id = NULL, origin_row_id = NULL, "
                "       origin_owner = NULL, sync_batch_id = NULL, updated_at = datetime('now') "
                " WHERE id = ? AND user_id = ? AND sync_readonly = 1" % KIND,
                (p['memberId'], MEMBER_USER))
            if r1.rowcount != 1:
                raise RuntimeError('成员行 %s 更新 %d 行（期望 1）' % (p['memberId'], r1.rowcount))
            # ② 总部行 → 成员行的只读镜像
            r2 = conn.execute(
                "UPDATE %s SET sync_readonly = 1, origin_user_id = ?, origin_row_id = ?, "
                "       origin_owner = ?, updated_at = datetime('now') "
                " WHERE id = ? AND user_id = ? AND sync_readonly = 0 AND origin_user_id IS NULL" % KIND,
                (MEMBER_USER, p['memberId'], source_label, p['ownerId'], OWNER_USER))
            if r2.rowcount != 1:
                raise RuntimeError('总部行 %s 更新 %d 行（期望 1）' % (p['ownerId'], r2.rowcount))
        conn.commit()
    except Exception as e:
        conn.rollback()
        print('❌ 写库失败，已整体回滚：%s' % e)
        conn.close()
        return 4

    # ---------- 复核 ----------
    ok_m = conn.execute(
        "SELECT COUNT(*) FROM %s WHERE user_id=? AND merged_into IS NULL "
        "AND sync_readonly=0 AND origin_user_id IS NULL" % KIND, (MEMBER_USER,)).fetchone()[0]
    ok_o = conn.execute(
        "SELECT COUNT(*) FROM %s WHERE user_id=? AND merged_into IS NULL "
        "AND sync_readonly=1 AND origin_user_id=?" % KIND, (OWNER_USER, MEMBER_USER)).fetchone()[0]
    conn.close()
    print('\n✅ 写库完成（%.2fs）' % (time.time() - t0))
    print('   成员 user%d 自有行：%d' % (MEMBER_USER, ok_m))
    print('   总部 user%d 指向 user%d 的镜像行：%d' % (OWNER_USER, MEMBER_USER, ok_o))
    if ok_o != len(pairs):
        print('⚠️ 总部镜像行数与计划不符，请立即复核')
        return 5
    print('\n🔴 别忘了：pm2 start webgis-backend（库改完必须重启，否则内存库覆盖回去）')
    return 0


if __name__ == '__main__':
    sys.exit(main())
