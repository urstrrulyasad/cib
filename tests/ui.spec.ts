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
