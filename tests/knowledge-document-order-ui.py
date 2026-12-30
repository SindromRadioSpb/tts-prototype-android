"""Isolated browser test. No live API, no files except test fixture modules."""
import json
import os
import threading
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[1]
fixture="""
<script type=module>
import {openDocumentOrder} from '/public/js/knowledge/document-order-ui.mjs';
const sha='a'.repeat(64);
const ids={documentId:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',editionId:'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',sha256:sha};
const info={...ids,count:3,firstAnchor:'pdf:1',sourceVerified:true};
let pages=[
 {...ids,anchor:'pdf:1',physical:1,text:'שלום עולם',revision:1,prev:null,next:'pdf:2'},
 {...ids,anchor:'pdf:2',physical:2,text:'',needsOcr:true,revision:1,prev:'pdf:1',next:'pdf:3'},
 {...ids,anchor:'pdf:3',physical:3,text:'ספר חדש',revision:1,prev:'pdf:2',next:null}
];
window.fixture={info,pages,valid:true,calls:[],open(lang='ru',ownerId='alice'){
 return openDocumentOrder({ownerId,lang,current:{...ids,title:'ספר',anchor:'pdf:3'},verifyOwner:async()=>this.valid,local:async(action,arg)=>{
  this.calls.push({action,arg});
  return structuredClone(action==='document-info'?this.info:this.pages.find(p=>p.anchor===arg.anchor));
 }});
}};
window.ready=true;
</script>"""
posts=[]
orders=[]
class Handler(SimpleHTTPRequestHandler):
 def __init__(self,*a,**k):super().__init__(*a,directory=str(ROOT),**k)
 def log_message(self,*_):pass
 def answer(self,value,status=200):
  b=json.dumps(value).encode();self.send_response(status);self.send_header('Content-Type','application/json')
  self.send_header('Content-Length',str(len(b)));self.end_headers();self.wfile.write(b)
 def do_GET(self):
  if self.path=='/':
   b=fixture.encode();self.send_response(200);self.send_header('Content-Type','text/html; charset=utf-8')
   self.send_header('Content-Length',str(len(b)));self.end_headers();self.wfile.write(b)
  elif self.path=='/api/auth/me':self.answer({'ok':True,'user':{'id':'alice'},'csrf':'fixture'})
  elif self.path=='/api/me/assistant':self.answer({'ok':True,'cloud':True,'open_orders':len(orders),'orders':orders})
  else:super().do_GET()
 def do_POST(self):
  assert self.path=='/api/me/assistant/orders'
  body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
  assert self.headers.get('X-LP-CSRF')=='fixture'
  posts.append(body)
  order={'status':'QUEUED','order_id':'ao_'+str(len(posts)).zfill(24)}
  orders.append(order);self.answer({'ok':True,'order':order},201)

def run():
 srv=ThreadingHTTPServer(('127.0.0.1',0),Handler)
 thread=threading.Thread(target=srv.serve_forever,daemon=True);thread.start()
 try:
  with sync_playwright() as p:
   browser=p.chromium.launch(executable_path=os.getenv('LP_TEST_CHROMIUM') or None,headless=True,args=['--no-sandbox'])
   page=browser.new_page(viewport={'width':390,'height':844})
   page.goto(f'http://127.0.0.1:{srv.server_port}/');page.wait_for_function('window.ready')
   page.evaluate('void fixture.open()')
   page.wait_for_selector('#documentOrderPlan input[type=checkbox]:visible')
   assert not posts
   assert page.locator('#documentOrderConfirm').is_disabled()
   page.locator('#documentOrderPlan input[type=checkbox]').first.check()
   assert page.locator('#documentOrderConfirm').is_disabled()
   page.locator('#documentOrderPlan input[type=checkbox]').last.check()
   page.locator('#documentOrderConfirm').click()
   page.locator('#documentOrderPreview').wait_for(state='visible')
   assert not posts
   page.locator('#documentOrderPreview').click()
   page.locator('#documentOrderQuote blockquote').wait_for(state='visible')
   assert page.locator('#documentOrderQuote blockquote').inner_text()=='שלום עולם'
   assert not posts
   page.locator('#documentOrderSend').click()
   page.wait_for_function("document.querySelector('#documentOrderPlan')?.hidden===false")
   assert len(posts)==1 and posts[0]['text']=='שלום עולם'
   assert posts[0]['knowledge']['anchor']=='pdf:1' and posts[0]['privateLesson'] is True
   assert posts[0]['knowledge']['end']==len('שלום עולם')
   local_state=page.evaluate('JSON.stringify({...localStorage})')
   assert 'שלום' not in local_state and 'ספר חדש' not in local_state and 'ao_' in local_state
   page.get_by_role('button',name='Закрыть',exact=True).click()
   page.evaluate("void fixture.open('he')")
   page.wait_for_selector('#documentOrderPlan input[type=checkbox]:visible')
   assert page.locator('#documentOrderDialog').get_attribute('dir')=='rtl'
   page.locator('#documentOrderPlan input[type=checkbox]').first.check()
   page.locator('#documentOrderPlan input[type=checkbox]').last.check()
   page.locator('#documentOrderConfirm').click()
   page.locator('#documentOrderPreview').wait_for(state='visible')
   page.locator('#documentOrderPreview').click()
   page.locator('#documentOrderQuote blockquote').wait_for(state='visible')
   assert page.locator('#documentOrderQuote blockquote').inner_text()=='ספר חדש'
   # Change OCR/text revision after preview: no second network submission.
   page.evaluate("fixture.pages[2].revision=2")
   page.locator('#documentOrderSend').click()
   page.wait_for_function("document.querySelector('#documentOrderPlan')?.hidden===false")
   assert len(posts)==1
   assert 'השתנו' in page.locator('#documentOrderDialog [aria-live=polite]').inner_text()
   page.get_by_role('button',name='סגירה',exact=True).click()
   page.evaluate("fixture.info.sourceVerified=false; void fixture.open('en')")
   page.wait_for_function("document.querySelector('#documentOrderDialog [aria-live=polite]')?.textContent.includes('blocked')")
   assert page.locator('#documentOrderConfirm').is_disabled()
   assert len(posts)==1
   browser.close()
 finally:srv.shutdown();srv.server_close();thread.join(timeout=3)
 print('whole-document UI: local plan, consent, one part, owner-local resume, stale revision and original verification OK')
if __name__=='__main__':run()
