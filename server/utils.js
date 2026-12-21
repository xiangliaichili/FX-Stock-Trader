'use strict';

/**
 * 统一响应信封工具。
 * 所有接口都返回 { code, message, data } 结构；
 * 业务成功用 ok()，错误用 fail()（直接设置 HTTP 状态码）。
 */

/**
 * 成功响应。
 * @param {object} res     Express 响应对象
 * @param {*}      data    业务数据，可为 null
 * @param {number} code    业务码，默认 0 表示成功
 * @param {string} msg     提示信息
 * @returns {object} 同一个 res（便于链式/提前 return）
 */
function ok(res, data = null, code = 0, msg = '') {
  const status = code && code !== 0 ? code : 200;
  return res.status(status).json({ code, message: msg, data });
}

/**
 * 失败响应。
 * @param {object} res      Express 响应对象
 * @param {number} status   HTTP 状态码
 * @param {string} message  错误信息
 * @param {*}      data     附加数据，默认 null
 */
function fail(res, status, message, data = null) {
  return res.status(status).json({ code: status, message, data });
}

module.exports = { ok, fail };
