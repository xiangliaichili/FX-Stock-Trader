'use strict';
/* 本地存储适配：与原站 localStorage 键名一致，数据只留在本机。 */

const KEYS = {
  records: 'fx_records_v1',
  ledger: 'fx_ledger_v1',
  save: 'fx_save_v1',
  guide: 'fx_guide_v1',
  bgm: 'fx_bgm_v1',
  bgmIdx: 'fx_bgm_idx_v1',
  intro: 'fx_intro_v1',
  music: 'fx_music_lib_v1'
};

function get(key, fallback) {
  try {
    const v = wx.getStorageSync(key);
    return (v === '' || v === null || v === undefined) ? fallback : v;
  } catch (e) { return fallback; }
}
function set(key, value) {
  try { wx.setStorageSync(key, value); return true; } catch (e) { return false; }
}
function remove(key) {
  try { wx.removeStorageSync(key); return true; } catch (e) { return false; }
}

module.exports = { KEYS, get, set, remove };
