import {test} from 'node:test'
import assert from 'node:assert/strict'
import {parseDocument,serializeDocument,changeDocument,emptyValue,readPath,pointer,numberInput,numberDraftDocument} from '../ui/json-document.js'

test('JSON configuration round-trips scalar types, arrays, empty containers, Unicode and BOM with CRLF',()=>{
 const text='\uFEFF{\r\n    "文本": "0012",\r\n    "enabled": false,\r\n    "ratio": 0.25,\r\n    "empty": null,\r\n    "groups": [1, 2],\r\n    "nested": {}\r\n}\r\n'
 const parsed=parseDocument(text);assert.equal(parsed.error,undefined)
 const next=changeDocument(parsed.value,{kind:'set',path:['enabled'],value:true})
 const encoded=serializeDocument(next,text)
 assert.ok(encoded.startsWith('\uFEFF{\r\n    "文本"'))
 assert.ok(encoded.endsWith('\r\n'));assert.equal(encoded.includes('\r\r\n'),false)
 assert.deepEqual(parseDocument(encoded).value,{文本:'0012',enabled:true,ratio:.25,empty:null,groups:[1,2],nested:{}})
 assert.equal(parsed.value.enabled,false)
 for(const [text,value] of [['null',null],['true',true],['5',5],['"a"','a'],['[]',[]]])assert.deepEqual(parseDocument(text).value,value)
 assert.equal(emptyValue('null'),null)
})

test('configuration refuses lossy numbers, duplicate keys and excessive depth while keeping raw JSON available',()=>{
 for(const text of ['{"id":9007199254740993}','{"number":1e400}','{"fraction":1.0000000000000001}','{"x":1,"x":2}','{"x":1,"\\u0078":2}','['.repeat(62)+'0'+']'.repeat(62)])assert.ok(parseDocument(text).error,text)
 for(const text of ['{"a":0.1,"b":1e-7,"c":2.50}','{"x":{"x":1},"y":{"x":2}}','"brace } and escaped \\" text"'])assert.equal(parseDocument(text).error,undefined,text)
 assert.ok(parseDocument('{bad').error)
 assert.ok(parseDocument('{"negativeZero":-0}').error)
})

test('field edits preserve special keys without prototype pollution and array edits keep their types and order',()=>{
 const value=JSON.parse('{"__proto__":{"enabled":false},"constructor":"saved","":"empty","items":[null,false,"12",3]}')
 let edited=changeDocument(value,{kind:'set',path:['__proto__','enabled'],value:true})
 edited=changeDocument(edited,{kind:'add',path:['extra'],value:{nested:[]}})
 edited=changeDocument(edited,{kind:'move',path:['items',3],delta:-1})
 edited=changeDocument(edited,{kind:'delete',path:['items',0]})
 assert.deepEqual(edited.items,[false,3,'12']);assert.equal(edited.__proto__.enabled,true)
 assert.equal({}.enabled,undefined);assert.equal(edited.constructor,'saved');assert.equal(edited[''],'empty')
 assert.equal(readPath(edited,['toString']).exists,false)
 assert.throws(()=>changeDocument(edited,{kind:'add',path:['constructor'],value:0}),/同名/)
 assert.notEqual(pointer([]),pointer(['']));assert.equal(pointer(['a/b','~']),'/a~1b/~0')
})

test('number controls reject empty and imprecise input, obey bounds and accept useful decimal notation',()=>{
 for(const text of ['', '-', 'NaN', 'Infinity', '1e', '9007199254740993','1.0000000000000001'])assert.ok(numberInput(text).error)
 assert.equal(numberInput('.5').value,.5);assert.equal(numberInput('1.').value,1)
 assert.ok(numberInput('0.5',{min:.6}).error);assert.ok(numberInput('1.7',{max:1.6}).error)
 assert.equal(numberInput('1.25',{min:.6,max:1.6}).value,1.25)
 assert.ok(numberInput('-0').error)
})

test('numeric draft handoff replaces exact tokens at nested paths without parsing or rounding the input',()=>{
 const source='\uFEFF{\r\n  "a/b": [2, {"~": 3}],\r\n  "text": "2 and 3",\r\n  "__proto__": {"": 4}\r\n}\r\n'
 const draft=numberDraftDocument(source,{'/a~1b/0':{text:'9007199254740993',error:'precision'},'/a~1b/1/~0':{text:'-',error:'incomplete'},'/__proto__/':{text:'1.0000000000000001',error:'precision'}})
 assert.equal(draft,source.replace('[2,','[9007199254740993,').replace('"~": 3','"~": -').replace('"": 4','"": 1.0000000000000001'))
 assert.equal(numberDraftDocument('2',{'':{text:'1e',error:'incomplete'}}),'1e')
 assert.equal(numberDraftDocument('[2]',{'/0':{text:'2.',error:undefined}}),'[2]')
 assert.throws(()=>numberDraftDocument('{"x":2}',{'/missing':{text:'-',error:'incomplete'}}),/字段已变化/)
})
