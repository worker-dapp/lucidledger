import React, { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { ROLE_HOME, getStoredRole } from '../utils/roles';

const ProtectedRoute = ({ children, requiredRole }) => {
    const { user, isLoading, isAuthenticated } = useAuth();
    const [waitingForAuth, setWaitingForAuth] = useState(true);

    // Wait a bit for authentication state to settle after redirect
    useEffect(() => {
        if (!isLoading) {
            // Give auth provider a moment to fully load user state
            const timer = setTimeout(() => {
                setWaitingForAuth(false);
            }, 500);
            return () => clearTimeout(timer);
        }
    }, [isLoading, isAuthenticated, user]);

    // Someone we already know is logged in sees the page at once. The wait is only for the
    // moment before we would send a person away.
    const isKnown = isAuthenticated === true && !!user;

    if (isLoading || (waitingForAuth && !isKnown)) {
        return (
            <div className="flex items-center justify-center min-h-screen">
                <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-blue-500"></div>
            </div>
        );
    }

    // Check both isAuthenticated and user to be safe
    // Handle undefined isAuthenticated from auth SDK (same as App.jsx)
    const isUserAuthenticated = isAuthenticated === true || (user && isAuthenticated !== false);
    
    if (!isUserAuthenticated) {
        return <Navigate to="/" replace />;
    }

    if (requiredRole) {
        const currentRole = getStoredRole();

        if (!currentRole) {
            return <Navigate to="/" replace />;
        }

        if (currentRole !== requiredRole) {
            return <Navigate to={ROLE_HOME[currentRole] || '/'} replace />;
        }
    }

    return children;
};

export default ProtectedRoute;
