import { type HttpContext, redirect } from '@tsootr/http'
import { view } from '@tsootr/vue'
import { CustomerRepository } from './repositories'
import { NewCustomerInput } from './schemas'
import CustomersPage from './views/index.vue'

/** `GET /customers`: the customers, and the form to add one. */
export async function listCustomers({ get }: HttpContext) {
  return view(CustomersPage, { customers: await get(CustomerRepository).byName() })
}

/** `POST /customers`. */
export async function addCustomer({ get, request }: HttpContext) {
  const input = await request.validate(NewCustomerInput)
  await get(CustomerRepository).create({ ...input, phone: input.phone ?? null })
  return redirect().route('customers.index').with('success', `Added ${input.name}`)
}
