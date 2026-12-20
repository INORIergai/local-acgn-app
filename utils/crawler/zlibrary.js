/**
 * Z-Library 爬虫
 * 世界上最大的电子图书馆
 *
 * 说明：
 *  - 搜索页为 JS 渲染，纯 HTTP 拿不到结果，需优先走浏览器（CDP user-browser）方案
 *  - 域名为动态镜像，构造函数接受 baseUrl，默认走 1lib.sk（当前可用）
 *  - 搜索卡片结构：div.book-item.resItemBoxBooks > z-bookcard[href][download] > img[data-src] + [slot=title]
 */

const { Request } = require('./base');
const cheerio = require('cheerio');

// 候选镜像（按优先级），避免单一域名失效导致刮削全挂
const MIRRORS = ['https://1lib.sk', 'https://z-lib.id', 'https://z-lib.io'];

/**
 * 规范化封面 URL（2026-12-20）
 *
 * 实测两个坑：
 *  1) 镜像前缀型 URL：搜索页里的 img src 常常是
 *     'https://z-lib.id/https://s3proxy-alp2-covers.cdn-zlib.sk/covers299/...'
 *     —— 把真实 CDN 地址套在镜像域名后面。这种 URL 下载会**一直挂着直到超时**
 *     （实测 urllib 25s 超时 / node fetch 15s abort ⇒ "The operation was aborted"），
 *     剥掉前缀用真实 CDN 直链就秒回 200。
 *  2) covers299 是缩略图规格（299x398 / 26KB），宽度不达标 ⇒ 被健康判定拒收；
 *     同一张图的 covers1500 规格是原图（实测 600x800/215KB、1200x1580/153KB）。
 */
function normalizeCoverUrl(u) {
    let s = String(u || '').trim();
    if (!s) return s;
    // 剥掉镜像前缀（后面紧跟 http:// 才剥，避免误伤正常路径）
    s = s.replace(/^https?:\/\/[^/]+\/(?=https?:\/\/)/i, '');
    // 缩略图规格升级为原图规格
    s = s.replace(/\/covers\d+\//i, '/covers1500/');
    return s;
}

class ZLibraryCrawler {
  constructor(config = {}) {
    this.baseUrl = (config.baseUrl || 'https://1lib.sk').replace(/\/+$/, '');
    this.request = new Request(config);
    this.loggedIn = false;
    // round112：扫描器需要区分「源挂了 / 被墙」与「真的没这本书」，
    // 否则只能对每个文件都重撞一次（每个 ~4.5s × 数千文件 = 永远扫不完）
    this.lastError = '';
    this.networkFailed = false;
  }

  /**
   * 尝试解析搜索页 HTML（支持 HTTP 与浏览器两种来源）
   */
  _parseSearchHtml(html, baseUrl) {
    const $ = cheerio.load(html);
    const results = [];

    // 新版卡片：div.book-item.resItemBoxBooks > z-bookcard
    $('.book-item.resItemBoxBooks').each((i, el) => {
      const $el = $(el);
      const card = $el.find('z-bookcard').first();
      const href = card.attr('href') || '';
      const download = card.attr('download') || '';
      const title = card.find('[slot="title"]').first().text().trim() ||
                    card.attr('title') || '';
      const author = card.find('[slot="author"]').first().text().trim() ||
                     card.attr('author') || '';
      const img = card.find('img').first();
      let cover = img.attr('data-src') || img.attr('src') || '';
      const year = card.attr('year') || '';
      const publisher = card.attr('publisher') || '';
      const extension = card.attr('extension') || '';
      const filesize = card.attr('filesize') || '';
      const rating = card.attr('rating') || '';

      if (!title) return;

      if (cover && !/^https?:/.test(cover)) cover = baseUrl + cover;
      cover = normalizeCoverUrl(cover);
      const fullUrl = /^https?:/.test(href) ? href : baseUrl + href;

      results.push({
        title,
        cover,
        url: fullUrl,
        downloadUrl: download ? (baseUrl + download) : '',
        author,
        year,
        publisher,
        extension,
        filesize,
        rating,
        source: 'zlibrary'
      });
    });

    // 兼容旧版选择器
    if (results.length === 0) {
      $('.resItemBox, .book-item, .item, .result-item').each((i, el) => {
        const $el = $(el);
        const title = $el.find('.title, .name, h3, h2, .bookTitle').first().text().trim();
        const cover = $el.find('img').attr('data-src') || $el.find('img').attr('src') || '';
        const href = $el.find('a').first().attr('href') || '';
        const author = $el.find('.author, .writers, .bookAuthor').first().text().trim();
        const year = $el.find('.year, .bookYear').first().text().trim();
        const publisher = $el.find('.publisher, .bookPublisher').first().text().trim();
        if (title) {
          results.push({
            title,
            cover: cover ? normalizeCoverUrl(baseUrl + (cover.startsWith('/') ? cover : '/' + cover)) : '',
            url: /^https?:/.test(href) ? href : baseUrl + href,
            downloadUrl: '',
            author,
            year,
            publisher,
            extension: '',
            filesize: '',
            rating: '',
            source: 'zlibrary'
          });
        }
      });
    }

    return results;
  }

  /**
   * 浏览器搜索（CDP user-browser，JS 渲染后可拿到真实卡片）
   */
  async _searchByBrowser(keyword) {
    const userBrowser = require('./user-browser');
    let lastErr = '';
    for (const domain of [this.baseUrl, ...MIRRORS.filter(m => m !== this.baseUrl)]) {
      const base = domain.replace(/\/+$/, '');
      const url = `${base}/s/?q=${encodeURIComponent(keyword)}`;
      try {
        console.log(`[Z-Library] 浏览器搜索: ${url}`);
        const { html, finalUrl } = await userBrowser.fetchPage(url, { cfWaitMs: 30000 });
        if (finalUrl.includes('chromewebdata') || userBrowser.isCloudflareChallenge(html)) {
          console.log(`[Z-Library] ${base} 被拦截，尝试下一镜像`);
          lastErr = 'Cloudflare 拦截';
          continue;
        }
        const results = this._parseSearchHtml(html, base);
        if (results.length > 0) {
          this.baseUrl = base;
          this.networkFailed = false;
          this.lastError = '';
          console.log(`[Z-Library] 浏览器搜索成功，共 ${results.length} 条 (${base})`);
          return results;
        }
      } catch (e) {
        console.log(`[Z-Library] 浏览器搜索失败 ${base}: ${e.message.split('\n')[0]}`);
        lastErr = e.message.split('\n')[0] || String(e);
      }
    }
    // 三个镜像全部走了异常/拦截 → 判定「源级故障」，供扫描器熔断（round112）
    if (lastErr) {
      this.networkFailed = true;
      this.lastError = lastErr;
    }
    return [];
  }

  /**
   * 搜索书籍
   */
  async search(keyword, options = {}) {
    // 1. 先尝试 HTTP 直连（部分镜像可能 SSR）
    const params = new URLSearchParams({ q: keyword, ...options });
    const url = `${this.baseUrl}/s/?${params.toString()}`;
    try {
      const res = await this.request.get(url);
      const html = await res.text();
      const httpResults = this._parseSearchHtml(html, this.baseUrl);
      if (httpResults.length > 0) {
        console.log(`[Z-Library] HTTP搜索成功，共 ${httpResults.length} 条`);
        return httpResults;
      }
    } catch (e) {
      console.log(`[Z-Library] HTTP搜索不可用: ${e.message.split('\n')[0]}`);
    }

    // 2. HTTP 拿不到 → 浏览器方案
    return this._searchByBrowser(keyword);
  }

  /**
   * 获取书籍详情
   */
  async getDetail(url) {
    try {
      const $ = await this.request.getHtml(url);

      const title = $('.book-title, h1, .title, #bookTitle, [slot="title"]').first().text().trim();
      let cover = $('.book-cover img, .cover img, #bookCoverImg, z-bookcard img').first().attr('data-src') ||
                  $('.book-cover img, .cover img, #bookCoverImg, z-bookcard img').first().attr('src') || '';
      if (cover && !/^https?:/.test(cover)) cover = this.baseUrl + cover;
      cover = normalizeCoverUrl(cover);
      const description = $('.book-description, .description, .intro, #bookDescription').first().text().trim();
      const author = $('.author, .writers, .book-author, #bookAuthors, [slot="author"]').first().text().trim();

      const info = {};
      $('.info-item, .meta-item, .book-info li, .detail-info li, .property_item').each((i, el) => {
        const text = $(el).text().trim();
        const parts = text.split(/[:：]/);
        if (parts.length >= 2) {
          const key = parts[0].trim();
          const value = parts.slice(1).join(':').trim();
          info[key] = value;
        }
      });

      const downloadUrl = $('.download-btn a, #downloadButton').attr('href') || '';

      return {
        title,
        cover,
        description,
        author,
        info,
        downloadUrl,
        source: 'zlibrary',
        url
      };
    } catch (e) {
      console.log('[Z-Library] 获取详情失败:', e.message);
      return null;
    }
  }

  /**
   * 根据文件名搜索并获取最佳匹配
   */
  async searchByFileName(fileName) {
    let name = fileName.replace(/\.[^.]+$/, '');
    name = name.replace(/\[.*?\]/g, '');
    name = name.replace(/\(.*?\)/g, '');
    name = name.replace(/【.*?】/g, '');
    name = name.replace(/(epub|mobi|pdf|txt|azw3|docx|zip|rar|电子书|全本|完整版|精校版)/gi, '');
    name = name.replace(/[-_.]/g, ' ');
    name = name.trim().replace(/\s+/g, ' ');
    if (name.length < 2) return null;

    const results = await this.search(name);
    if (results.length === 0) return null;

    // ★ 相似度闸门（round26续）：宁可不配图，绝不写错封面。
    //   原实现 best 初值 = results[0]，且没有最低分门槛 ⇒ 只要 search 返回了任何结果，
    //   哪怕标题毫不相干，也会把 results[0] 的封面写进库（配错图比没图更糟）。
    //   现统一走 title-match 的 pickBest（阈值 0.6），不达标直接放弃。
    const { pickBest } = require('./title-match');
    const best = pickBest(results, name, 0.6);
    if (!best) {
      console.log(`[Z-Library] 「${name}」${results.length} 条候选均未达相似度阈值 0.6，放弃（宁可不配图）`);
      return null;
    }

    const detail = await this.getDetail(best.url);
    if (!detail) {
      return {
        title: best.title || name,
        originalTitle: best.title || '',
        description: '',
        author: best.author || '',
        cover: best.cover || '',
        releaseDate: best.year || '',
        genres: []
      };
    }

    return {
      title: detail.title || best.title,
      originalTitle: detail.title || '',
      description: detail.description || '',
      author: detail.author || best.author || '',
      cover: detail.cover || best.cover || '',
      releaseDate: best.year || '',
      genres: []
    };
  }
}

module.exports = ZLibraryCrawler;
