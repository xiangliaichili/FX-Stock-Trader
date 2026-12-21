'use strict';

/**
 * 地区字典（省级行政区），与 PHP 版 php-server/api/lib/regions.php 保持一致。
 * 仅用于排行榜的地区分类；港澳台按规范名称书写。
 */

const REGIONS = [
  { code: 'BJ', name: '北京' },
  { code: 'TJ', name: '天津' },
  { code: 'HE', name: '河北' },
  { code: 'SX', name: '山西' },
  { code: 'NM', name: '内蒙古' },
  { code: 'LN', name: '辽宁' },
  { code: 'JL', name: '吉林' },
  { code: 'HL', name: '黑龙江' },
  { code: 'SH', name: '上海' },
  { code: 'JS', name: '江苏' },
  { code: 'ZJ', name: '浙江' },
  { code: 'AH', name: '安徽' },
  { code: 'FJ', name: '福建' },
  { code: 'JX', name: '江西' },
  { code: 'SD', name: '山东' },
  { code: 'HA', name: '河南' },
  { code: 'HB', name: '湖北' },
  { code: 'HN', name: '湖南' },
  { code: 'GD', name: '广东' },
  { code: 'GX', name: '广西' },
  { code: 'HI', name: '海南' },
  { code: 'CQ', name: '重庆' },
  { code: 'SC', name: '四川' },
  { code: 'GZ', name: '贵州' },
  { code: 'YN', name: '云南' },
  { code: 'XZ', name: '西藏' },
  { code: 'SN', name: '陕西' },
  { code: 'GS', name: '甘肃' },
  { code: 'QH', name: '青海' },
  { code: 'NX', name: '宁夏' },
  { code: 'XJ', name: '新疆' },
  { code: 'TW', name: '中国台湾' },
  { code: 'HK', name: '中国香港' },
  { code: 'MO', name: '中国澳门' }
];

const MAP = REGIONS.reduce((acc, r) => { acc[r.code] = r.name; return acc; }, {});

function regionName(code) {
  const c = String(code || '').toUpperCase().trim();
  return MAP[c] || '';
}

function regionValid(code) {
  return regionName(code) !== '';
}

module.exports = { REGIONS, regionName, regionValid };
