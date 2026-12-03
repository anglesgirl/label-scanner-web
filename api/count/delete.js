// POST /api/count/delete { tray, material, date } → 删除一行清点。
// 同步一致性与旧版相同：删的是 Turso 里的行；App 下次同步拉取时，
// 本地未改过、远程已无的行会一并删掉，不会再推回来。

const { tursoPipeline, tursoErr, tursoConfigured } = require("../../lib/turso");
const { authUser } = require("../../lib/auth");
const { ok, fail, readJsonBody, withHandler } = require("../../lib/http");

module.exports = withHandler(async (req, res) => {
  if (req.method !== "POST") return fail(res, 405, "仅支持 POST");
  if (!authUser(req)) return fail(res, 401, "未登录");
  if (!tursoConfigured()) return fail(res, 500, "未配置远程库");
  const body = await readJsonBody(req);
  const tray = String(body.tray || "").trim();
  const material = String(body.material || "").trim();
  const date = String(body.date || "").trim();
  if (!tray || !material || !date) return fail(res, 400, "删除参数不完整");
  const results = await tursoPipeline([
    {
      type: "execute",
      stmt: {
        sql: "DELETE FROM count_records WHERE tray_code = ? AND material_code = ? AND label_date = ?",
        args: [
          { type: "text", value: tray },
          { type: "text", value: material },
          { type: "text", value: date },
        ],
      },
    },
  ]);
  const err = tursoErr(results, 0);
  if (err) return fail(res, 500, "删除失败：" + err);
  return ok(res, {});
});
