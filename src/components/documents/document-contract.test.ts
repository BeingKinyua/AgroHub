import assert from "node:assert/strict";
import {documentModules,documentUploadValid,workflowDocumentPath,maxUploadBytes,documentModuleHref} from "./document-contract";
assert.equal(Object.keys(documentModules).length,8);
for(const [module,config] of Object.entries(documentModules)){
 assert.ok(config.kinds.length>0,module+" needs a real entity type");
 assert.ok(config.categories.length>0,module+" needs categories");
 assert.ok(config.view.endsWith(".view"));
 assert.ok(config.manage.includes("."));
 assert.equal(documentModuleHref(module as keyof typeof documentModules),"/"+module+"?tab=documents");
}
assert.equal(documentUploadValid({type:"application/pdf",size:1024}),true);
assert.equal(documentUploadValid({type:"image/png",size:maxUploadBytes}),true);
assert.equal(documentUploadValid({type:"application/pdf",size:maxUploadBytes+1}),false);
assert.equal(documentUploadValid({type:"text/html",size:200}),false);
assert.equal(documentUploadValid({type:"application/pdf",size:0}),false);
assert.equal(documentUploadValid(null),false);
const id="c498c8af-6f51-4110-b49b-44c95cb1e640";
const path=workflowDocumentPath("customers",id,"evidence.pdf");
assert.ok(path.startsWith("customers/"+id+"/"));
assert.ok(path.endsWith(".pdf"));
assert.equal(workflowDocumentPath("inventory",id,"evidence.exe").endsWith(".pdf"),true);
console.log("Contextual Documents contract checks passed.");
