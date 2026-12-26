using System;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.Core;

// The isolated packaging test uses only fixed checks and a local sample. No
// debugging port, user scripts, credentials or third-party calls are needed.
internal static class Acceptance
{
    private static async Task Check(CoreWebView2 web, string condition)
    {
        for (int i = 0; i < 300; i++)
        {
            if (await web.ExecuteScriptAsync("Boolean(" + condition + ")") == "true") return;
            await Task.Delay(100);
        }
        throw new InvalidOperationException("桌面验收失败 " + condition);
    }

    private static async Task VerifyAgentSettings(CoreWebView2 web, bool create)
    {
        await web.ExecuteScriptAsync("document.querySelector('[title=生成设置]').click()");
        await Check(web, "document.querySelectorAll('dialog .agent-line select').length === 9");
        // Only the first launch edits the settings. The second must load them from disk.
        string[][] settings = {
            new[] { "剧本编剧", "codex", "gpt-6.3-astra", "high" },
            new[] { "美术统筹", "harness", "deepseek-v4-pro", "max" },
            new[] { "分镜导演", "deepseek", "deepseek-flash", "off" },
            new[] { "图片生成", "comfyui", "flux-2-klein-4b" },
            new[] { "视频生成", "comfyui", "wan2.2-ti2v-5b", "720p" }
        };
        string[] suffixes = { "", "模型", "思考强度" };
        foreach (string[] row in settings)
        {
            for (int i = 0; i < row.Length - 1; i++)
            {
                string field = "document.querySelector('dialog select[aria-label=" + row[0] +
                    (i == 2 && row[0] == "视频生成" ? "分辨率" : suffixes[i]) + "]')";
                string expected = "'" + row[i+1] + "'";
                if (create)
                {
                    await Check(web, "!" + field + ".disabled");
                    await web.ExecuteScriptAsync("((s)=>{s.value=" + expected +
                        ";s.dispatchEvent(new Event('change',{bubbles:true}))})(" + field + ")");
                }
                await Check(web, field + ".value===" + expected);
            }
        }
        // Inspect both choices without changing the saved 5B selection or starting a render.
        await Check(web, @"(()=>{
            const model = document.querySelector('dialog select[aria-label=视频生成模型]');
            return !model.disabled && model.value === 'wan2.2-ti2v-5b' &&
                [['wan2.2-ti2v-5b','5B'],['wan2.2-i2v-a14b-q4-k-m','A14B']].every(([id,label]) =>
                    Array.from(model.options).some(o => !o.disabled && o.value === id && o.text.includes(label)));
        })()");
        Program.Trace(create ? "WanOptions create" : "WanOptions reopen");
        await web.ExecuteScriptAsync("document.querySelector('dialog button.primary').click()");
        await Check(web, "!document.querySelector('dialog')");
    }

    private static async Task VerifyProjectFolder(CoreWebView2 web)
    {
        await Check(web, @"(()=>{
            const b = document.querySelector('.model-status + button[aria-label=打开本地路径]');
            if (!b || b.disabled) return false;
            const r = b.getBoundingClientRect();
            return b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        })()");
        // The host must ignore any payload with extra path data.
        await web.ExecuteScriptAsync(@"window.chrome.webview.postMessage({action:'open-project-folder',path:'elsewhere'});
            window.chrome.webview.postMessage('open-project-folder/elsewhere');
            document.querySelector('button[aria-label=打开本地路径]').click()");
        await Check(web, "document.querySelector('.toast')?.textContent.includes('所有项目共用此目录')");
        await web.ExecuteScriptAsync("document.querySelector('.toast').click()");
    }

    internal static async Task Verify(CoreWebView2 web)
    {
        string step = Environment.GetEnvironmentVariable("MUXU_DESKTOP_TEST_STEP");
        if (step == "components")
        {
            await Check(web, "document.querySelector('.studio h1')");
            await web.ExecuteScriptAsync(@"(async()=>{
              const read=async path=>(await (await fetch('/api/'+path,{method:'POST',
                headers:{'Content-Type':'application/json'},body:'{}'})).json()).value;
              const [status,sound]=await Promise.all([read('status'),read('sound-status')]);
              const local=status.media.comfyui;
              window.componentCheck=[local.canStart || (local.ready && local.images['z-image-turbo'].ready &&
                local.images['flux-2-klein-4b'].ready),sound.speech.ready,sound.sync.ready,sound.music.ready,
                sound.latentsync.ready && sound.latentsync.segmented, sound.postprocess.upscale && sound.postprocess.interpolate]
            })()");
            await Check(web, "Array.isArray(window.componentCheck)");
            Program.Trace("PASS components " + await web.ExecuteScriptAsync("window.componentCheck"));
            return;
        }
        if (step != "create" && step != "reopen" && step != "accounts") return;
        if (step == "accounts")
        {
            // Optional status-only smoke test using the installed CLIs. Never start a turn.
            await Check(web, "document.querySelector('.model-status .dot:not(.wait)')");
            await web.ExecuteScriptAsync("document.querySelector('.model-status').click()");
            await Check(web, "document.querySelectorAll('.access-provider').length === 5");
            string logins = await web.ExecuteScriptAsync(@"['Antigravity','DeepSeek Harness'].map(name =>
                Array.from(document.querySelectorAll('.access-provider')).some(p =>
                    p.querySelector('strong').textContent === name && p.querySelector('.access-ready')))");
            Program.Trace("PASS accounts " + logins);
            return;
        }
        await Check(web, "document.querySelector('.studio h1') && document.querySelector('.model-status .dot:not(.wait)')");
        await Check(web, "document.querySelector('.style-card img')?.naturalWidth > 0 && window.isSecureContext");
        if (step == "create")
        {
            await web.ExecuteScriptAsync("document.querySelector('.model-status').click()");
            await Check(web, "['未安装 codex CLI','未安装 gemini CLI','请配置 DeepSeek API Key','Antigravity','DeepSeek Harness'].every(t=>document.body.innerText.includes(t))");
            await web.ExecuteScriptAsync("document.querySelector('dialog [aria-label=关闭]').click()");
            await Check(web, "!document.querySelector('dialog')");
            await web.ExecuteScriptAsync("Array.from(document.querySelectorAll('.style-card')).find(b=>b.textContent==='东方奇幻').click()");
            await Check(web, "document.querySelector('.style-card.selected')?.textContent==='东方奇幻'");
            await web.ExecuteScriptAsync("document.querySelector('[title=画面比例]').scrollIntoView({block:'nearest'}); document.querySelector('[title=画面比例]').click()");
            await Check(web, @"document.querySelectorAll('.ratios button').length === 6 &&
                Array.from(document.querySelectorAll('.ratios button')).every(b=>{
                    const r = b.getBoundingClientRect();
                    return b.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2));
                })");
            await web.ExecuteScriptAsync("document.querySelector('.ratios button:last-child').click()");
            await Check(web, "document.querySelector('[title=画面比例]').textContent.includes('9:16 竖屏') && !document.querySelector('.ratios')");
            await web.ExecuteScriptAsync("document.querySelector('button.example').click()");
            await Check(web, "document.querySelector('.inspiration .primary')?.textContent==='使用离线示例'");
            await web.ExecuteScriptAsync("document.querySelector('.inspiration .primary').click()");
            await Check(web, "document.querySelector('[aria-label=创作构想]').value.includes('东方奇幻')");
            await web.ExecuteScriptAsync("document.querySelector('.composer .submit').click()");
            await Check(web, "document.body.textContent.includes('生成第 1 集正文') && document.body.textContent.includes('已保存')");
            await VerifyProjectFolder(web);
            await web.ExecuteScriptAsync("document.querySelector('[title=返回工作室]').click()");
        }
        await Check(web, "document.querySelector('.studio .project-card b')?.innerText.length && document.documentElement.dataset.busy==='false'");
        string title = await web.ExecuteScriptAsync("document.querySelector('.studio .project-card b').innerText");
        if (step == "reopen") await VerifyProjectFolder(web);
        await VerifyAgentSettings(web, step == "create");
        if (step == "reopen")
        {
            // The test harness supplies an isolated CLI that checks the actual prompt.
            await web.ExecuteScriptAsync("Array.from(document.querySelectorAll('.style-card')).find(b=>b.textContent==='未来科幻').click()");
            await Check(web, "document.querySelector('.style-card.selected')?.textContent==='未来科幻'");
            await web.ExecuteScriptAsync("document.querySelector('button.example').click()");
            await Check(web, "document.querySelector('.inspiration select')?.value==='codex' && !document.querySelector('.inspiration .primary').disabled");
            await web.ExecuteScriptAsync("document.querySelector('.inspiration .primary').click()");
            await Check(web, "document.querySelector('[aria-label=创作构想]').value.includes('《星舰失重》')");
            await VerifyWriterChat(web);
        }
        Program.Trace("PASS " + step + " " + title);
    }

    private static async Task VerifyWriterChat(CoreWebView2 web)
    {
        await web.ExecuteScriptAsync(@"window.fillTestText=(el,text)=>{
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,text);
            el.dispatchEvent(new Event('input',{bubbles:true}));
        }; Array.from(document.querySelectorAll('.writing-tabs button')).find(b=>b.textContent.includes('上传剧本')).click()");
        await Check(web, "document.querySelector('.composer .drop .btn:last-child')");
        await web.ExecuteScriptAsync("document.querySelector('.composer .drop .btn:last-child').click()");
        await Check(web, "document.querySelector('[aria-label=剧本原文]')");
        await web.ExecuteScriptAsync(@"fillTestText(document.querySelector('[aria-label=剧本原文]'),
            '第1集 失重\n舱门打开。\n第2集 寂静\n主控室熄灯。')");
        await Check(web, "!document.querySelector('.composer .submit').disabled");
        await web.ExecuteScriptAsync("document.querySelector('.composer .submit').click()");
        await Check(web, "document.querySelector('[aria-label=发送给编剧]')");
        await web.ExecuteScriptAsync("fillTestText(document.querySelector('.chat-input textarea'),'逐集审阅全剧并改一改第二集的灯光')");
        await Check(web, "!document.querySelector('.chat-send').disabled");
        await web.ExecuteScriptAsync("document.querySelector('.chat-send').click()");
        await Check(web, "document.querySelector('dialog .primary')?.textContent==='确认发送'");
        await Check(web, "document.querySelector('dialog [aria-label=起始集]')?.value==='1' && document.querySelector('dialog [aria-label=结束集]')?.value==='2'");
        await web.ExecuteScriptAsync("document.querySelector('dialog .primary').click()");
        await Check(web, "document.querySelector('.proposal .primary')?.disabled===false && document.querySelector('.grow').value==='舱门打开。' && document.body.textContent.includes('第一集建议')");
        await web.ExecuteScriptAsync("document.querySelector('.proposal .primary').click()");
        await Check(web, "document.querySelector('dialog .compare')?.textContent.includes('一盏红灯')");
        await web.ExecuteScriptAsync("document.querySelector('dialog .primary').click()");
        await Check(web, "document.querySelector('.grow').value==='主控室只剩一盏红灯。' && document.documentElement.dataset.busy==='false'");
    }
}
