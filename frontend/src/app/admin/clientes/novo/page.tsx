"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient, type Client, type ClientInput } from "@/features/admin/api";
import { ClientForm } from "@/features/admin/ClientForm";
import { PasswordReveal } from "@/features/admin/fields";

export default function NewClientPage() {
  const router = useRouter();
  const [created, setCreated] = useState<{ client: Client; password: string } | null>(null);
  return (
    <div className="max-w-md space-y-4">
      <h1 className="text-2xl font-bold tracking-tight">{created ? "Cliente criado" : "Novo cliente"}</h1>
      {created ? (
        <PasswordReveal
          login={created.client.login}
          password={created.password}
          onDone={() => router.replace(`/admin/clientes/${created.client.id}`)}
        />
      ) : (
        <ClientForm onSubmit={async (input) => setCreated(await createClient(input as ClientInput))} />
      )}
    </div>
  );
}
