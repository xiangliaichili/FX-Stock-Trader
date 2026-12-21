<?php
/**
 * 地区字典（省级行政区）。
 *
 * 用途：排行榜的「地区」维度。用户自己选择归属地区，仅作游戏内分类展示，
 * 不代表任何政治含义。港澳台按规范名称书写（中国香港 / 中国澳门 / 中国台湾）。
 *
 * 代码为 GB/T 2260 的两位字母惯用缩写，前后端共用（前端从接口读取，不硬编码）。
 */

/** @return array<int,array{code:string,name:string}> */
function fx_regions() {
    static $list = null;
    if ($list !== null) return $list;
    $list = [
        ['code' => 'BJ', 'name' => '北京'],
        ['code' => 'TJ', 'name' => '天津'],
        ['code' => 'HE', 'name' => '河北'],
        ['code' => 'SX', 'name' => '山西'],
        ['code' => 'NM', 'name' => '内蒙古'],
        ['code' => 'LN', 'name' => '辽宁'],
        ['code' => 'JL', 'name' => '吉林'],
        ['code' => 'HL', 'name' => '黑龙江'],
        ['code' => 'SH', 'name' => '上海'],
        ['code' => 'JS', 'name' => '江苏'],
        ['code' => 'ZJ', 'name' => '浙江'],
        ['code' => 'AH', 'name' => '安徽'],
        ['code' => 'FJ', 'name' => '福建'],
        ['code' => 'JX', 'name' => '江西'],
        ['code' => 'SD', 'name' => '山东'],
        ['code' => 'HA', 'name' => '河南'],
        ['code' => 'HB', 'name' => '湖北'],
        ['code' => 'HN', 'name' => '湖南'],
        ['code' => 'GD', 'name' => '广东'],
        ['code' => 'GX', 'name' => '广西'],
        ['code' => 'HI', 'name' => '海南'],
        ['code' => 'CQ', 'name' => '重庆'],
        ['code' => 'SC', 'name' => '四川'],
        ['code' => 'GZ', 'name' => '贵州'],
        ['code' => 'YN', 'name' => '云南'],
        ['code' => 'XZ', 'name' => '西藏'],
        ['code' => 'SN', 'name' => '陕西'],
        ['code' => 'GS', 'name' => '甘肃'],
        ['code' => 'QH', 'name' => '青海'],
        ['code' => 'NX', 'name' => '宁夏'],
        ['code' => 'XJ', 'name' => '新疆'],
        ['code' => 'TW', 'name' => '中国台湾'],
        ['code' => 'HK', 'name' => '中国香港'],
        ['code' => 'MO', 'name' => '中国澳门'],
    ];
    return $list;
}

/** 代码 → 名称；未知代码返回空串。 */
function fx_region_name($code) {
    $code = strtoupper(trim((string)$code));
    if ($code === '') return '';
    foreach (fx_regions() as $r) {
        if ($r['code'] === $code) return $r['name'];
    }
    return '';
}

/** 代码是否合法。 */
function fx_region_valid($code) {
    return fx_region_name($code) !== '';
}
