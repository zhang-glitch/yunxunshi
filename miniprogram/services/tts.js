/**
 * 古诗朗读 · 微信同声传译插件（WechatSI）
 * 免费、零后端、零密钥。需在小程序后台「设置→第三方设置→插件管理」添加
 * 「微信同声传译」插件（AppID wx069ba97219f66d99）后才可用。
 * 未添加 / 非微信环境 / 插件报错时全部静默降级，不影响其他功能。
 *
 * 朗读文本用带标点的原文（poem.content），朗读才有停顿节奏；
 * 竖排展示用的去标点 vlines 不用于朗读。
 */

var plugin = null;
var pluginChecked = false;
var audioCtx = null;

function getPlugin() {
  if (plugin) return plugin;              // 拿到过就复用
  if (pluginChecked) return null;         // 确实拿不到，本次进程内不再重试
  pluginChecked = true;
  try {
    if (typeof requirePlugin === 'function') {
      plugin = requirePlugin('WechatSI');
    }
  } catch (e) {
    console.warn('[tts] requirePlugin 失败', e);
    plugin = null;
  }
  return plugin;
}

/** 插件是否可用（后台是否已添加） */
function isSupported() {
  return !!getPlugin();
}

/** 停止当前朗读 */
function stop() {
  if (audioCtx) {
    try { audioCtx.stop(); audioCtx.destroy(); } catch (e) {}
    audioCtx = null;
  }
}

/**
 * 长文本切段：插件 textToSpeech 后台限制 content ≤ 50 字符。
 * 优先在句末标点（。！？；）断开，其次逗号顿号，最后硬切。
 */
function splitText(text, maxLen) {
  maxLen = maxLen || 48;
  if (text.length <= maxLen) return [text];
  var parts = [];
  var seg = '';
  var sentences = text.match(/[^。！？；]+[。！？；]?/g) || [text];
  for (var i = 0; i < sentences.length; i++) {
    var s = sentences[i];
    if (s.length > maxLen) {
      // 单句超长，按逗号顿号再切
      var subs = s.match(/[^，、]+[，、]?/g) || [s];
      for (var j = 0; j < subs.length; j++) {
        var t = subs[j];
        if (t.length > maxLen) {
          // 仍超长则硬切
          if (seg) { parts.push(seg); seg = ''; }
          for (var k = 0; k < t.length; k += maxLen) {
            parts.push(t.slice(k, k + maxLen));
          }
        } else if ((seg + t).length > maxLen) {
          if (seg) parts.push(seg);
          seg = t;
        } else {
          seg += t;
        }
      }
    } else if ((seg + s).length > maxLen) {
      parts.push(seg);
      seg = s;
    } else {
      seg += s;
    }
  }
  if (seg) parts.push(seg);
  return parts.filter(function (x) { return x; });
}

/** 按顺序播放语音队列（多段合成结果） */
function playQueue(files, opts) {
  var idx = 0;
  function next() {
    stop();
    if (idx >= files.length) {
      if (opts.onStop) opts.onStop();
      return;
    }
    var ctx = wx.createInnerAudioContext();
    audioCtx = ctx;
    // obeyMuteSwitch 必须在 src 之前设，部分基础库里赋值顺序反了会不生效。
    // 全局已在 app.js 用 wx.setInnerAudioOption 设过，这里再设一次是双保险。
    ctx.obeyMuteSwitch = false;
    var file = files[idx++];
    console.log('[tts] play segment', idx, 'src=', file);
    ctx.src = file;
    if (idx === 1) {
      ctx.onPlay(function () { console.log('[tts] onPlay'); if (opts.onStart) opts.onStart(); });
    }
    ctx.onEnded(function () { console.log('[tts] onEnded', idx); next(); });
    ctx.onError(function (err) {
      console.warn('[tts] onError', err && err.errMsg, err);
      stop();
      if (opts.onError) opts.onError(err);
    });
    ctx.play();
  }
  next();
}

/**
 * 朗读文本
 * @param {string} text 带标点的完整诗文
 * @param {object} opts { onStart, onStop, onError }
 */
function speak(text, opts) {
  opts = opts || {};
  var p = getPlugin();
  if (!p || !text) {
    if (opts.onError) opts.onError({ errMsg: '朗读插件未启用' });
    return false;
  }
  stop();
  try {
    // 插件单次合成限 50 字符，长诗自动切段、全部合成成功后顺序播放
    var segs = splitText(text, 48);
    var files = [];
    var failed = false;
    var done = 0;
    for (var i = 0; i < segs.length; i++) {
      (function (seg, order) {
        p.textToSpeech({
          lang: 'zh_CN',
          tts: true,
          content: seg,
          success: function (res) {
            if (failed) return;
            if (!res || !res.filename) {
              failed = true;
              if (opts.onError) opts.onError({ errMsg: '语音合成失败' });
              return;
            }
            files[order] = res.filename;
            done++;
            if (done === segs.length) playQueue(files, opts);
          },
          fail: function (err) {
            if (failed) return;
            failed = true;
            if (opts.onError) opts.onError(err);
          }
        });
      })(segs[i], i);
    }
    return true;
  } catch (e) {
    if (opts.onError) opts.onError(e);
    return false;
  }
}

/** 把一首诗拼成朗读文本：标题，朝代 作者。诗句。 */
function poemToSpeechText(poem) {
  if (!poem) return '';
  var title = poem.title || '';
  var dynasty = (poem.dynasty && poem.dynasty.name) || '';
  var author = (poem.author && poem.author.name) || '';
  var lines = Array.isArray(poem.content) ? poem.content.join('') : '';
  return title + '。' + dynasty + '，' + author + '。' + lines;
}

module.exports = {
  isSupported: isSupported,
  speak: speak,
  stop: stop,
  poemToSpeechText: poemToSpeechText
};
