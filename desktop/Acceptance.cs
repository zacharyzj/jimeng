using System;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.Core;

// The isolated packaging test uses only fixed checks and a local sample. No
// debugging port, user scripts, credentials or third-party calls are needed.
internal static class Acceptance
{
    private static async Task Check(CoreWebView2 web, string condition)
    {
        for (int i = 0; i < 150; i++)
        {
            if (await web.ExecuteScriptAsync("Boolean(" + condition + ")") == "true") return;
            await Task.Delay(100);
        }
        throw new InvalidOperationException("桌面验收失败 " + condition);
    }

    internal static async Task Verify(CoreWebView2 web)
    {
        string step = Environment.GetEnvironmentVariable("MUXU_DESKTOP_TEST_STEP");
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
            await web.ExecuteScriptAsync("document.querySelector('[title=返回工作室]').click()");
        }
        await Check(web, "document.querySelector('.studio .project-card b')?.innerText.length && document.documentElement.dataset.busy==='false'");
        string title = await web.ExecuteScriptAsync("document.querySelector('.studio .project-card b').innerText");
        if (step == "reopen")
        {
            // The test harness supplies an isolated CLI that checks the actual prompt.
            await web.ExecuteScriptAsync("Array.from(document.querySelectorAll('.style-card')).find(b=>b.textContent==='未来科幻').click()");
            await Check(web, "document.querySelector('.style-card.selected')?.textContent==='未来科幻'");
            await web.ExecuteScriptAsync("document.querySelector('button.example').click()");
            await Check(web, "document.querySelector('.inspiration select')?.value==='codex' && !document.querySelector('.inspiration .primary').disabled");
            await web.ExecuteScriptAsync("document.querySelector('.inspiration .primary').click()");
            await Check(web, "document.querySelector('[aria-label=创作构想]').value.includes('《星舰失重》')");
        }
        Program.Trace("PASS " + step + " " + title);
    }
}
