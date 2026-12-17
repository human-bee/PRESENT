from pathlib import Path
p=Path("src/canvas.tsx")
s=p.read_text().replace('if (import.meta.env.DEV) (window as Window & { __presentEditor?: Editor }).__presentEditor = editor;', '(window as Window & { __presentEditor?: Editor }).__presentEditor = editor;')
p.write_text(s)
p=Path("server/tldraw-storage.ts")
s=p.read_text().replace("    return super.transaction<T>", """    const ids:string[] = [];
    const completed = super.transaction<T>""").replace("            target.set(id, value);","            ids.push(id); target.set(id, value);").replace(" T>, options);",""" T>, options);
    if(ids.length) console.log('PROBE '+ JSON.stringify({at:performance.timeOrigin+performance.now(), ids}));
    return completed;""")
p.write_text(s)
p=Path('server/index.ts')
p.write_text(p.read_text().replace('  commonHeaders(res);',"""  if(req.method==='POST' && req.url?.startsWith('/api/')) {
    const at=performance.timeOrigin+performance.now(), path=req.url.split('?')[0];
    res.once('finish',()=>console.log('PROBE '+JSON.stringify({at,path,end:performance.timeOrigin+performance.now(),status:res.statusCode})));
  }
  commonHeaders(res);"""))
