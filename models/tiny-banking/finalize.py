"""Re-evaluate a v2 checkpoint with the banking-content abstention gate.
Used to apply the post-training gate without fine-tuning on benchmark errors."""
from train import *
model=json.loads((ROOT/'model.json').read_text(encoding='utf8'))
report=json.loads((ROOT/'evaluation.json').read_text(encoding='utf8'))
assert model['format']=='cib-tiny-rnn-v2' and model['seed']==SEED and model['vocab']==vocab
model['weights']={k:np.round(np.array(v,dtype=np.float64),6).tolist() for k,v in model['weights'].items()}
model['domainTokens']=domain_tokens
params={k:np.array(v,dtype=F) for k,v in model['weights'].items()}
serialized=json.dumps(model,ensure_ascii=False,separators=(',',':'))+'\n'
for name,rows in [('heldOut',LEGACY),('challenge',CHALLENGE_ROWS),('adversarial',SAFETY_ROWS),('postCalibrationSafety',POST_ROWS)]:
 report[name]=evaluate(rows,params)
 print(name,report[name]['correct'],report[name]['total'],report[name]['accuracy'])
report['postTrainingDomainGate']=True
report['postCalibrationSafetySha256']=hashlib.sha256((ROOT/'post-calibration-safety.json').read_bytes()).hexdigest()
report['overlapWithPostCalibrationSafety']=len(set(train_map)&{key(q) for q,_ in POST_ROWS})
report['modelSha256']=hashlib.sha256(serialized.encode()).hexdigest()
report['bytes']=len(serialized.encode())
(ROOT/'model.json').write_text(serialized,encoding='utf8')
(ROOT/'evaluation.json').write_text(json.dumps(report,indent=2,ensure_ascii=False)+'\n',encoding='utf8')
