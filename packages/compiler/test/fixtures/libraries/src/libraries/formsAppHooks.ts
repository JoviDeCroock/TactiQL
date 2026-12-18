// The app's own names for react-hook-form's hook, in a module of their own (formsWrapped.tsx calls them).
import { useForm } from 'react-hook-form';
export { useForm as useAppForm } from 'react-hook-form';
export const useTodoForm = useForm;
