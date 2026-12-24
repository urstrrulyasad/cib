import { test, expect } from '@playwright/test';

test('desktop workspace, role switching and payment navigation', async ({page})=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('/');
  await expect(page.getByRole('heading',{name:/good to see you/i})).toBeVisible();
  await expect(page.getByText('Available cash',{exact:true})).toBeVisible();
  await page.getByLabel('Select Active Persona').selectOption('usr-maker-1');
  await expect(page.getByRole('heading',{name:/good to see you, Tariq/i})).toBeVisible();
  await page.getByRole('button',{name:'Make a payment',exact:true}).click();
  await expect(page.getByRole('heading',{name:/payment/i}).first()).toBeVisible();
  await page.getByLabel('Select Demo company').selectOption('corp-asia');
  await expect(page.getByLabel('Select Active Persona')).not.toHaveValue('usr-maker-1');
  await expect(page.getByText('Loading corporate treasury workspace...')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('assistant is honest, read only and reset on persona switch',async({page})=>{
  await page.goto('/');
  await page.getByRole('button',{name:'Ask a question'}).click();
  await page.getByPlaceholder('Ask about balances, payments or approvals…').fill('Show balances');
  await page.getByRole('button',{name:'Send',exact:true}).click();
  await expect(page.getByText(/Rules-based assistant \(local model not enabled\)/)).toBeVisible();
  await page.getByRole('button',{name:'Close Copilot'}).click();
  await page.getByLabel('Select Active Persona').selectOption('usr-maker-1');
  await expect(page.getByRole('heading',{name:/Tariq/})).toBeVisible();
  await page.getByRole('button',{name:'Ask a question'}).click();
  await expect(page.getByText(/Rules-based assistant \(local model not enabled\)/)).toHaveCount(0);
});

test('mobile workspace fits the screen and menu opens',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.goto('/');
  await expect(page.getByRole('heading',{name:/good to see you/i})).toBeVisible();
  await expect(page.getByLabel('Primary navigation')).not.toHaveClass(/\bopen\b/);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(392);
  await page.getByRole('button',{name:'Open navigation menu'}).click();
  await expect(page.getByLabel('Select Demo company')).toBeVisible();
  await page.getByRole('button',{name:'Close navigation menu'}).click();
  await expect(page.getByRole('heading',{name:/what would you like to do/i})).toBeVisible();
});

test('authenticated pilot UI has no persona picker, supports Arabic RTL and reviews payment before submission',async({page})=>{
 const account={id:'acc-test',name:'Operating account',currency:'AED',country:'AE',accountNumber:'10001234',availableBalance:10000,canDebit:true,canApprove:false};
 const workspace={corporate:{name:'Synthetic Holdings',baseCurrency:'AED'},actor:{id:'maker',name:'Test Maker',role:'MAKER'},accounts:[account],beneficiaries:[{id:'ben-1',name:'Synthetic Supplier',country:'IN',currency:'INR',accountSuffix:'4567'}],payments:[],approvals:[],aiConfigured:false,assistantEnabled:true,paymentEnabled:true};
 let submitted=0;
 await page.route('**/api/auth/v1/status',route=>route.fulfill({json:{mode:'oidc',authenticated:true}}));
 await page.route('**/api/pilot/v1/workspace',route=>route.fulfill({json:workspace}));
 await page.route('**/api/cib/v1/payments/quote',route=>route.fulfill({json:{quoteId:'qt-1',principalAmount:100,sourceCurrency:'AED',settlementCurrency:'INR',totalFee:5,totalDebitAmount:105,beneficiaryReceivesAmount:2200,expiresAt:new Date(Date.now()+600000).toISOString()}}));
 await page.route('**/api/cib/v1/payments',route=>{submitted++;expect(route.request().headers()['idempotency-key']).toBeTruthy();expect(route.request().postDataJSON().quoteId).toBe('qt-1');return route.fulfill({json:{payment:{id:'p-1'}}});});
 await page.setViewportSize({width:390,height:844});await page.goto('/');
 await expect(page.getByRole('heading',{name:/welcome, test/i})).toBeVisible();
 await expect(page.getByLabel('Select Active Persona')).toHaveCount(0);
 await page.getByRole('button',{name:'العربية'}).click();await expect(page.locator('html')).toHaveAttribute('dir','rtl');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(392);
 await page.getByRole('button',{name:'English'}).click();await expect(page.locator('html')).toHaveAttribute('dir','ltr');
 await page.getByRole('button',{name:'Payments',exact:true}).click();
 await page.getByLabel('Amount (AED)').fill('100.00');await page.getByLabel('Payment purpose').fill('Synthetic invoice');
 await page.getByRole('button',{name:'Review payment'}).click();await expect(page.getByRole('heading',{name:'Review your payment'})).toBeVisible();
 expect(submitted).toBe(0);
 await page.getByRole('button',{name:'Submit for approval'}).click();
 await expect(page.getByRole('status')).toContainText('Payment submitted for approval');expect(submitted).toBe(1);
});

test('pilot cash planning, ERP preview and statement export stay scoped and require explicit payment review',async({page})=>{
 const account={id:'acc-test',name:'Operating account',currency:'AED',country:'AE',accountNumber:'10001234',availableBalance:10000,canDebit:true,canApprove:false};
 const workspace={corporate:{name:'Synthetic Holdings',baseCurrency:'AED'},actor:{id:'maker',name:'Test Maker',role:'MAKER'},accounts:[account],beneficiaries:[{id:'ben-1',name:'Synthetic Supplier',country:'IN',currency:'INR',accountSuffix:'4567'}],payments:[],approvals:[],aiConfigured:false,assistantEnabled:true,paymentEnabled:true};
 await page.route('**/api/auth/v1/status',route=>route.fulfill({json:{mode:'oidc',authenticated:true}}));
 await page.route('**/api/pilot/v1/workspace',route=>route.fulfill({json:workspace}));
 await page.route('**/api/pilot/v1/cash-plan',route=>{
   expect(route.request().postDataJSON().accountId).toBe('acc-test');
   return route.fulfill({json:{opening:10000,closing:10050,lowest:10000,firstShortfall:null,currency:'AED',daily:[{date:'2026-12-24',net:50,closing:10050}]}});
 });
 await page.route('**/api/pilot/v1/erp-preview',route=>{
   expect(route.request().postDataJSON().rows[0].beneficiaryId).toBe('ben-1');
   return route.fulfill({json:[{reference:'INV-001',row:1,status:'READY',accountId:'acc-test',beneficiaryId:'ben-1',beneficiaryName:'Synthetic Supplier',amount:'100.00',currency:'AED',purpose:'Synthetic invoice'}]});
 });
 await page.route('**/api/pilot/v1/statement?accountId=acc-test',route=>route.fulfill({json:[{reference:'SAMPLE-001',direction:'CREDIT',amount:'100.00',currency:'AED',createdAt:'2026-12-24T00:00:00Z'}]}));
 await page.route('**/api/pilot/v1/journal?accountId=acc-test',route=>route.fulfill({json:[{paymentId:'p-test',currency:'AED',transition:'RESERVE',revision:1,createdAt:'2026-12-24T00:00:00Z',legs:[{bucket:'AVAILABLE',side:'DEBIT',minor:'10000'},{bucket:'RESERVED',side:'CREDIT',minor:'10000'}]}]}));
 let submissions=0;
 await page.route('**/api/cib/v1/payments',route=>{submissions++;return route.abort();});
 await page.setViewportSize({width:390,height:844});await page.goto('/');
 await page.getByRole('button',{name:'Cash planner',exact:true}).click();
 await page.getByRole('button',{name:'Use sample'}).click();
 await page.getByRole('button',{name:'Calculate scenario'}).click();
 await expect(page.getByText('No shortfall in this scenario.')).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(392);
 await page.getByRole('button',{name:'ERP import',exact:true}).click();
 await page.getByRole('button',{name:'Use sample'}).click();
 await page.getByRole('button',{name:'Validate rows'}).click();
 await expect(page.getByRole('status')).toContainText('1 / 1');
 await page.getByRole('button',{name:'Review payment'}).click();
 await expect(page.getByLabel('Amount (AED)')).toHaveValue('100.00');
 await expect(page.getByLabel('Payment purpose')).toHaveValue('Synthetic invoice');
 expect(submissions).toBe(0);
 await page.getByRole('button',{name:'Statements',exact:true}).click();
 await page.getByRole('button',{name:'Load account activity'}).click();
 await expect(page.getByText('SAMPLE-001')).toBeVisible();
 await expect(page.getByText('RESERVE',{exact:true})).toBeVisible();
 const downloadPromise=page.waitForEvent('download');
 await page.getByRole('button',{name:'Export CSV'}).click();
 expect((await downloadPromise).suggestedFilename()).toBe('cib-statement.csv');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(392);
 expect(submissions).toBe(0);
});

test('default demo exposes the real treasury API and ERP draft without an identity provider',async({page})=>{
 await page.goto('/');
 await expect(page.getByRole('heading',{name:/good to see you/i})).toBeVisible();
 await page.getByLabel('Select Active Persona').selectOption('usr-maker-1');
 await expect(page.getByRole('heading',{name:/good to see you, Tariq/i})).toBeVisible();
 await page.getByRole('button',{name:'Cash planner',exact:true}).click();
 await page.getByRole('button',{name:'Use sample'}).click();
 await page.getByRole('button',{name:'Calculate scenario'}).click();
 await expect(page.getByText('No shortfall in this scenario.')).toBeVisible();
 await page.getByRole('button',{name:'ERP import',exact:true}).click();
 await page.getByLabel('Choose a CSV file (optional)').setInputFiles({name:'synthetic-payments.csv',mimeType:'text/csv',buffer:Buffer.from('reference,accountId,beneficiaryId,amount,purpose\nINV-001,acc-ae-ops,ben-gulf-1,100.00,Synthetic invoice')});
 await page.getByRole('button',{name:'Validate rows'}).click();
 await expect(page.getByRole('status')).toContainText('1 / 1');
 await page.getByRole('button',{name:'Review payment'}).click();
 await expect(page.locator('#pay-amount')).toHaveValue('100.00');
 await expect(page.locator('#pay-purpose')).toHaveValue('Synthetic invoice');
 await expect(page.locator('#pay-allowlist')).toHaveValue('ben-gulf-1');
 await expect(page.locator('#pay-from')).toHaveValue('acc-ae-ops');
 await page.getByRole('button',{name:'Statements',exact:true}).click();
 await page.getByRole('button',{name:'Load account activity'}).click();
 await expect(page.getByRole('heading',{name:'Statement entries'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Export CSV'})).toBeVisible();
});
