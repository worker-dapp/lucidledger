import React from "react";
import { Link } from "react-router-dom";
import {
  Building2,
  Shield,
  Users,
  Rocket,
  LogOut,
} from "lucide-react";
import LogoutButton from "../components/LogoutButton";

const AdminDashboard = () => {
  const cards = [
    {
      title: "Manage Employers",
      description: "Review and approve employer accounts before they can post jobs.",
      icon: Building2,
      to: "/admin/employers",
      color: "text-green-600",
      bg: "bg-green-50",
    },
    {
      title: "Manage Mediators",
      description: "Add, remove, and manage approved mediators. Assign mediators to disputed contracts.",
      icon: Users,
      to: "/admin/mediators",
      color: "text-blue-600",
      bg: "bg-blue-50",
    },
    {
      title: "Deploy Factory",
      description: "Deploy a new WorkContractFactory contract from your admin smart wallet.",
      icon: Rocket,
      to: "/admin/deploy-factory",
      color: "text-purple-600",
      bg: "bg-purple-50",
    },
  ];

  return (
    <div className="min-h-screen bg-gray-50">
      <header className="bg-white border-b border-gray-200">
        <div className="container mx-auto px-6 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <Shield className="h-8 w-8 text-[#0D3B66]" />
              <div>
                <h1 className="text-xl font-semibold text-[#0D3B66]">Admin Dashboard</h1>
                <p className="text-sm text-gray-500">Platform administration tools</p>
              </div>
            </div>
            <LogoutButton className="flex items-center gap-2 px-3 py-2 text-sm text-gray-600 hover:text-gray-800 hover:bg-gray-100 rounded-lg transition-colors">
              <LogOut className="h-4 w-4" />
              Sign Out
            </LogoutButton>
          </div>
        </div>
      </header>

      <main className="container mx-auto px-6 py-8 max-w-4xl">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {cards.map((card) => (
            <Link
              key={card.to}
              to={card.to}
              className="bg-white rounded-xl border border-gray-200 p-6 hover:shadow-md transition-shadow group"
            >
              <div className={`w-12 h-12 rounded-lg ${card.bg} flex items-center justify-center mb-4`}>
                <card.icon className={`h-6 w-6 ${card.color}`} />
              </div>
              <h2 className="text-lg font-semibold text-[#0D3B66] group-hover:text-[#0a2d4d] mb-2">
                {card.title}
              </h2>
              <p className="text-sm text-gray-600">{card.description}</p>
            </Link>
          ))}
        </div>
      </main>
    </div>
  );
};

export default AdminDashboard;
