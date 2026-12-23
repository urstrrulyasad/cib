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
