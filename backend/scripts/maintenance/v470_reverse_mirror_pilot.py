#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
v1.13.470 同步方向反转：把「总部下发只读镜像」反转为「子公司自有源 → 总部只读镜像」

背景（2026-12-08 确认的业务口径）：
  子公司账号是「我的门店」的日常维护方（增 / 删 / 改），总公司按需同步子公司的更新。
  现状正好相反：总部 26 名下 963 行为自有源，4 个地区子公司各持分区只读镜像。

范围：`--member` 逗号分隔，默认 27（首轮试点）。全量＝4,18,25,27。
  user27 118（已迁移 17:10）/ user4 604 / user18 121 / user25 120。

为什么后端零改动：
  syncCore.buildPlan 已有镜像刷新分支 ——
    mirror = SELECT * WHERE user_id=target AND origin_user_id=source AND origin_row_id=row.id
    if (mirror) → diffFields → counts.updated++   （走 UPDATE，不经过业务键判重）
  只要把总部行改造成「指向子公司行」的镜像，之后前端「子公司 → 集团」拉取就会自动刷成「更新 N」。

映射来源（零猜测）：
  成员行 m 的 origin_row_id 本来就指向总部行 o.id（历史下发时写入），直接沿用。

⚠️ 生产执行铁律：后端是 sql.js **内存库**，⛔ 直接改磁盘文件会被内存库覆盖。
   必须：pm2 stop webgis-backend → 执行本脚本 --apply → pm2 start webgis-backend。
⚠️ 快照必须在 **pm2 stop 之后** 再打 —— 停机前磁盘文件可能落后于内存库
   （实测 12-08：快照少一行 10:17 创建的门店，停机刷盘后才出现）。

用法：
  python3 v470_reverse_mirror_pilot.py --member 4,18,25          # 只读 dry-run
  python3 v470_reverse_mirror_pilot.py --member 4,18,25 --apply   # 写库（须先停 pm2）
"""

import argparse
import json
import os
import sqlite3
import sys
import time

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


def collect_pairs(conn, member_uid):
    """取「成员镜像行 → 总部源行」的配对，并逐条校验前置条件。"""
    rows = conn.execute(
        "SELECT id, origin_row_id, store_code, name, latitude, longitude, "
        "       sync_readonly, origin_user_id, origin_owner, sync_batch_id "
        "  FROM %s "
        " WHERE user_id = ? AND merged_into IS NULL AND sync_readonly = 1 "
        "   AND origin_user_id = ? "
        " ORDER BY id" % KIND,
        (member_uid, OWNER_USER)
    ).fetchall()

    pairs, problems = [], []
    for (mid, oid, mcode, mname, mlat, mlng, mro, morigin, mowner, mbatch) in rows:
        if oid is None:
            problems.append({'member': member_uid, 'memberId': mid, 'name': mname,
                             'reason': 'origin_row_id 为空，无法定位总部行'})
            continue
        o = conn.execute(
            "SELECT id, user_id, store_code, name, sync_readonly, origin_user_id, merged_into "
            "  FROM %s WHERE id = ?" % KIND, (oid,)
        ).fetchone()
        if not o:
            problems.append({'member': member_uid, 'memberId': mid, 'name': mname,
                             'reason': '总部行 id=%s 不存在' % oid})
            continue
        (oid2, ouid, ocode, oname, oro, oorigin, omerged) = o
        if ouid != OWNER_USER:
            problems.append({'member': member_uid, 'memberId': mid, 'name': mname,
                             'reason': '总部行 user_id=%s ≠ %s' % (ouid, OWNER_USER)})
            continue
        if omerged is not None:
            problems.append({'member': member_uid, 'memberId': mid, 'name': mname,
                             'reason': '总部行已软删（merged_into=%s）' % omerged})
            continue
        if (ocode or '').strip() != (mcode or '').strip():
            problems.append({'member': member_uid, 'memberId': mid, 'name': mname,
                             'reason': 'store_code 不一致：成员=%r 总部=%r' % (mcode, ocode)})
            continue
        if oro != 0 or oorigin is not None:
            problems.append({'member': member_uid, 'memberId': mid, 'name': mname,
                             'reason': '总部行状态非自有（sync_readonly=%s origin_user_id=%s），可能已被改过'
                                       % (oro, oorigin)})
            continue
        pairs.append({
            'member': member_uid, 'memberId': mid, 'ownerId': oid2,
            'storeCode': mcode, 'name': mname,
            # 回滚所需原值（成员行）
            'm_before': {'sync_readonly': mro, 'origin_user_id': morigin,
                         'origin_row_id': oid, 'origin_owner': mowner, 'sync_batch_id': mbatch},
        })
    return pairs, problems


def build_rollback_sql(pairs):
    lines = ['-- v1.13.470 回滚脚本（反向还原）', '-- 用法：停 pm2 后 sqlite3 webgis.db < 本文件；再起 pm2',
             'BEGIN IMMEDIATE;']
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
               p['memberId'], p['member'])
        )
        lines.append(
            "UPDATE %s SET sync_readonly=0, origin_user_id=NULL, origin_row_id=NULL, origin_owner=NULL, sync_batch_id=NULL "
            "WHERE id=%d AND user_id=%d;"
            % (KIND, p['ownerId'], OWNER_USER)
        )
    lines.append('COMMIT;')
    return '\n'.join(lines) + '\n'


def parse_members(raw):
    out = []
    for part in str(raw).split(','):
        part = part.strip()
        if not part:
            continue
        uid = int(part)
        if uid == OWNER_USER:
            raise SystemExit('❌ --member 不能包含总部 user%d' % OWNER_USER)
        if uid not in out:
            out.append(uid)
    if not out:
        raise SystemExit('❌ --member 为空')
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--db', default='/var/www/Report4biz/backend/database/webgis.db')
    ap.add_argument('--member', default='27', help='子公司 user_id，逗号分隔（默认 27）')
    ap.add_argument('--apply', action='store_true', help='真正写库（默认只读 dry-run）')
    ap.add_argument('--rollback-out', default='/tmp/v470_rollback.sql')
    ap.add_argument('--plan-out', default='/tmp/v470_plan.json')
    args = ap.parse_args()

    if not os.path.exists(args.db):
        print('❌ 库不存在：%s' % args.db)
        return 2

    members = parse_members(args.member)
    readonly = not args.apply
    conn = open_db(args.db, readonly)

    # ---------- 收集 + 校验（全体成员） ----------
    all_pairs, all_problems, labels, per_member = [], [], {}, {}
    for uid in members:
        labels[uid] = display_name(conn, uid)
        pairs, problems = collect_pairs(conn, uid)
        per_member[uid] = len(pairs)
        all_pairs.extend(pairs)
        all_problems.extend(problems)

    print('=' * 72)
    print('v1.13.470 方向反转：%s → 改造成 user%d 的只读镜像'
          % (', '.join('user%d（%d 家）' % (u, per_member[u]) for u in members), OWNER_USER))
    print('模式：%s' % ('APPLY（写库）' if args.apply else 'DRY-RUN（只读）'))
    print('库：%s' % args.db)
    print('=' * 72)
    for uid in members:
        print('  user%-3d %-24s 配对 %d' % (uid, labels[uid], per_member[uid]))
    print('配对成功合计：%d 行' % len(all_pairs))
    print('校验失败：%d 行' % len(all_problems))
    for p in all_problems[:20]:
        print('  ⚠️  user%s 行%s  %s  ← %s' % (p['member'], p['memberId'], p.get('name', ''), p['reason']))
    if all_problems:
        print('⛔ 存在校验失败行，为保证「全成功或全不做」，本次不写库。先查清再跑。')
        conn.close()
        return 3
    if not all_pairs:
        print('⛔ 没有可迁移的配对行')
        conn.close()
        return 3

    print('\n样本（前 3 对）：')
    for p in all_pairs[:3]:
        print('  [user%d] 成员行 %s ←→ 总部行 %s  %s  %s'
              % (p['member'], p['memberId'], p['ownerId'], p['storeCode'], p['name']))

    with open(args.rollback_out, 'w', encoding='utf-8') as f:
        f.write(build_rollback_sql(all_pairs))
    print('\n回滚脚本已写入：%s（%d 条 UPDATE ×2）' % (args.rollback_out, len(all_pairs)))

    with open(args.plan_out, 'w', encoding='utf-8') as f:
        json.dump({'members': members, 'ownerUser': OWNER_USER, 'labels': labels,
                   'count': len(all_pairs), 'pairs': all_pairs}, f, ensure_ascii=False, indent=1)
    print('迁移计划已写入：%s' % args.plan_out)

    if not args.apply:
        print('\nDRY-RUN 结束，未写库。确认无误后加 --apply，且必须先 pm2 stop webgis-backend。')
        conn.close()
        return 0

    # ---------- 写库（单事务，全体成员全成功或全不做） ----------
    print('\n总部镜像行的 origin_owner（403 文案里的来源方）：')
    for uid in members:
        print('  user%d → %s' % (uid, labels[uid]))
    conn.close()
    conn = open_db(args.db, False)
    conn.execute('PRAGMA foreign_keys = ON')
    t0 = time.time()
    conn.execute('BEGIN IMMEDIATE')
    try:
        for p in all_pairs:
            # ① 成员行 → 自有源
            r1 = conn.execute(
                "UPDATE %s SET sync_readonly = 0, origin_user_id = NULL, origin_row_id = NULL, "
                "       origin_owner = NULL, sync_batch_id = NULL, updated_at = datetime('now') "
                " WHERE id = ? AND user_id = ? AND sync_readonly = 1" % KIND,
                (p['memberId'], p['member']))
            if r1.rowcount != 1:
                raise RuntimeError('成员行 %s 更新 %d 行（期望 1）' % (p['memberId'], r1.rowcount))
            # ② 总部行 → 成员行的只读镜像
            r2 = conn.execute(
                "UPDATE %s SET sync_readonly = 1, origin_user_id = ?, origin_row_id = ?, "
                "       origin_owner = ?, updated_at = datetime('now') "
                " WHERE id = ? AND user_id = ? AND sync_readonly = 0 AND origin_user_id IS NULL" % KIND,
                (p['member'], p['memberId'], labels[p['member']], p['ownerId'], OWNER_USER))
            if r2.rowcount != 1:
                raise RuntimeError('总部行 %s 更新 %d 行（期望 1）' % (p['ownerId'], r2.rowcount))
        conn.commit()
    except Exception as e:
        conn.rollback()
        print('❌ 写库失败，已整体回滚：%s' % e)
        conn.close()
        return 4

    # ---------- 复核 ----------
    print('\n✅ 写库完成（%.2fs）' % (time.time() - t0))
    bad = 0
    for uid in members:
        ok_m = conn.execute(
            "SELECT COUNT(*) FROM %s WHERE user_id=? AND merged_into IS NULL "
            "AND sync_readonly=0 AND origin_user_id IS NULL" % KIND, (uid,)).fetchone()[0]
        ok_o = conn.execute(
            "SELECT COUNT(*) FROM %s WHERE user_id=? AND merged_into IS NULL "
            "AND sync_readonly=1 AND origin_user_id=?" % KIND, (OWNER_USER, uid)).fetchone()[0]
        flag = '✅' if ok_o == per_member[uid] else '⚠️'
        if ok_o != per_member[uid]:
            bad += 1
        print('  %s user%-3d 自有行 %d / 总部指向它的镜像行 %d（计划 %d）'
              % (flag, uid, ok_m, ok_o, per_member[uid]))
    conn.close()
    if bad:
        print('⚠️ 有成员镜像行数与计划不符，请立即复核')
        return 5
    print('\n🔴 别忘了：pm2 start webgis-backend（库改完必须重启，否则内存库覆盖回去）')
    return 0


if __name__ == '__main__':
    sys.exit(main())
