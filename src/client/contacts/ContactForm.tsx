import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery } from '@tanstack/react-query'
import { PlusIcon, XIcon } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { actionQuery, api, errorMessageOf } from '@/client/api'
import { Button } from '@/client/components/ui/button'
import { Input } from '@/client/components/ui/input'
import { Label } from '@/client/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/client/components/ui/select'
import { Textarea } from '@/client/components/ui/textarea'
import type { ActionOutput } from '@/shared/actions'
import {
  CONTACT_STATUSES,
  CONTACT_STATUS_LABELS,
  NEW_CONTACT_FIELDS,
  contactFieldsSchema,
  type Contact,
  type ContactFields,
} from '@/shared/contacts'

const CONTACT_FIELD_NAMES = Object.keys(contactFieldsSchema.shape) as (keyof ContactFields)[]
const statusItems = CONTACT_STATUSES.map((status) => ({ value: status, label: CONTACT_STATUS_LABELS[status] }))

const FormField = (props: { label: string; htmlFor: string; error: string | undefined; children: React.ReactNode }) => (
  <div className="grid gap-1.5">
    <Label htmlFor={props.htmlFor}>{props.label}</Label>
    {props.children}
    {props.error && <p role="alert" className="text-sm text-destructive">{props.error}</p>}
  </div>
)

/**
 * The one form of a contact. With `contact` null it creates one, sent whole by "Create contact". An existing
 * contact has no "Save": each field is sent alone when the person leaves it. Mount it once the contact is
 * loaded: a Base UI Select first rendered without its value stays empty.
 */
export const ContactForm = (props: {
  contact: Contact | null
  onCreated?: (created: ActionOutput<'contact.create'>) => void
}) => {
  const people = useQuery(actionQuery('person.list', {}))
  const ownerItems = [
    { value: null, label: 'No owner' },
    ...(people.data?.people ?? []).map((person) => ({ value: person.id, label: person.name ?? person.email })),
  ]

  const form = useForm({
    resolver: zodResolver(contactFieldsSchema),
    // `values` follows the server: when the contact is read again, the fields the person is editing keep
    // what they typed, and the message under them, and the others take the new value.
    values: props.contact ? contactFieldsSchema.parse(props.contact) : NEW_CONTACT_FIELDS,
    resetOptions: { keepDirtyValues: true, keepErrors: true },
  })
  const { register, control, handleSubmit, setError, clearErrors, trigger, getValues, getFieldState, resetField } = form
  const { errors } = form.formState

  const createContact = useMutation({
    mutationFn: (fields: ContactFields) => api('contact.create', fields),
    onSuccess: props.onCreated,
    onError: (error) => setError('root', { message: errorMessageOf(error) }),
  })
  const updateContact = useMutation({
    mutationFn: (changes: { id: number } & Partial<ContactFields>) => api('contact.update', changes),
  })

  // The value last tried per field, as JSON: one on its way, refused or invalid is not tried again unchanged.
  const lastTriedValues = useRef<Partial<Record<keyof ContactFields, string>>>({})

  const saveField = async (name: keyof ContactFields) => {
    if (!props.contact) return
    const { isDirty, error } = getFieldState(name)
    if (!isDirty) {
      // Back to the saved value: nothing to send, and what was said of the value tried no longer holds.
      delete lastTriedValues.current[name]
      if (error) clearErrors(name)
      return
    }
    const typedValue = getValues(name)
    const typedJson = JSON.stringify(typedValue)
    if (lastTriedValues.current[name] === typedJson) return
    lastTriedValues.current[name] = typedJson
    if (!(await trigger(name))) return
    try {
      const { contact } = await updateContact.mutateAsync({ id: props.contact.id, [name]: typedValue })
      delete lastTriedValues.current[name]
      // Saved, so no longer dirty, unless the person went on typing in it: that is sent when they leave again.
      if (JSON.stringify(getValues(name)) === typedJson) resetField(name, { defaultValue: contact[name] })
    } catch (refusal) {
      setError(name, { message: errorMessageOf(refusal) })
    }
  }
  const saveChangedFields = () => CONTACT_FIELD_NAMES.forEach((name) => void saveField(name))

  // Closing the sheet or opening another contact fires no blur: what is still unsaved is sent on the way out.
  useEffect(() => saveChangedFields, [])

  const hasUnsavedField = Object.keys(errors).length > 0
  const saveStatus = updateContact.isPending ? 'Saving…'
    : hasUnsavedField ? 'Not saved: see the message under the field.'
    : updateContact.isSuccess ? 'Saved'
    : 'Changes save when you leave a field.'

  return (
    // Blur bubbles in React: leaving any text field saves it. A list, a date and a removal save as they change.
    <form
      noValidate
      onSubmit={props.contact ? (event) => event.preventDefault() : handleSubmit((fields) => createContact.mutate(fields))}
      onBlur={saveChangedFields}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="grid min-w-0 flex-1 content-start gap-4 overflow-y-auto px-4 pb-4">
        <FormField label="Name" htmlFor="name" error={errors.name?.message}>
          <Input id="name" autoComplete="off" aria-invalid={errors.name !== undefined} {...register('name')} />
        </FormField>

        <Controller
          control={control}
          name="emails"
          render={({ field }) => (
            <fieldset className="grid gap-1.5">
              <legend className="mb-1.5 text-sm leading-none font-medium">Email addresses</legend>
              {field.value.map((email, index) => (
                // The index is the key: an address has no identity of its own, and a key made of its text
                // would remount the input at every keystroke.
                <div key={index} className="grid gap-1.5">
                  <div className="flex gap-2">
                    <Input
                      type="email"
                      aria-label={`Email address ${index + 1}`}
                      aria-invalid={errors.emails?.[index] !== undefined}
                      value={email}
                      onChange={(event) => field.onChange(field.value.with(index, event.target.value))}
                      onBlur={field.onBlur}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove email address ${index + 1}`}
                      onClick={() => { field.onChange(field.value.toSpliced(index, 1)); saveChangedFields() }}
                    >
                      <XIcon />
                    </Button>
                  </div>
                  {errors.emails?.[index] && (
                    <p role="alert" className="text-sm text-destructive">{errors.emails[index].message}</p>
                  )}
                </div>
              ))}
              {errors.emails?.message && <p role="alert" className="text-sm text-destructive">{errors.emails.message}</p>}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="justify-self-start"
                onClick={() => field.onChange([...field.value, ''])}
              >
                <PlusIcon /> Add email
              </Button>
            </fieldset>
          )}
        />

        <FormField label="Phone" htmlFor="phone" error={errors.phone?.message}>
          <Input id="phone" type="tel" autoComplete="off" {...register('phone')} />
        </FormField>

        <div className="grid grid-cols-2 gap-4">
          <FormField label="Status" htmlFor="status" error={errors.status?.message}>
            <Controller
              control={control}
              name="status"
              render={({ field }) => (
                <Select items={statusItems} value={field.value} onValueChange={(value) => { field.onChange(value); saveChangedFields() }}>
                  <SelectTrigger id="status" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {statusItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              )}
            />
          </FormField>

          <FormField label="Follow up on" htmlFor="follow_up_on" error={errors.follow_up_on?.message}>
            {/* A Controller, as for the lists: register's own onChange runs before the field is marked dirty. */}
            <Controller
              control={control}
              name="follow_up_on"
              render={({ field }) => (
                <Input
                  id="follow_up_on"
                  type="date"
                  value={field.value ?? ''}
                  // An emptied date input holds '', which is no date: null.
                  onChange={(event) => { field.onChange(event.target.value || null); saveChangedFields() }}
                />
              )}
            />
          </FormField>
        </div>

        <FormField label="Owner" htmlFor="owner_person_id" error={errors.owner_person_id?.message}>
          <Controller
            control={control}
            name="owner_person_id"
            render={({ field }) => (
              <Select items={ownerItems} value={field.value} onValueChange={(value) => { field.onChange(value); saveChangedFields() }}>
                <SelectTrigger id="owner_person_id" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {ownerItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
                </SelectContent>
              </Select>
            )}
          />
        </FormField>

        <FormField label="Notes" htmlFor="notes" error={errors.notes?.message}>
          <Textarea id="notes" rows={6} {...register('notes')} />
        </FormField>
      </div>

      {props.contact ? (
        <p role="status" className={`border-t px-4 py-3 text-xs ${hasUnsavedField ? 'text-destructive' : 'text-muted-foreground'}`}>
          {saveStatus}
        </p>
      ) : (
        <div className="flex items-center justify-end gap-3 border-t p-4">
          {errors.root?.message && <p role="alert" className="mr-auto text-sm text-destructive">{errors.root.message}</p>}
          <Button type="submit" disabled={createContact.isPending}>Create contact</Button>
        </div>
      )}
    </form>
  )
}
